import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { generatedArtifactErrorCodes as codes } from '../contracts.js';
import { GeneratedArtifactError } from '../errors.js';
import type { DurableArtifactPublicationOptions } from './durable-contracts.js';
import { assertSafePath, systemErrorCode } from './safe-target.js';

/** 平台适配只承担目录同步；文件与目录项的发布顺序在此统一。 */
export interface DurableDirectoryBackend {
  syncDirectory(path: string): Promise<void>;
}

export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

export function failure(cause: unknown, details: Readonly<Record<string, unknown>>, cleanupCause?: unknown): GeneratedArtifactError {
  return new GeneratedArtifactError(cause instanceof GeneratedArtifactError ? cause.code : codes.durabilityUnknown, {
    ...(cause instanceof GeneratedArtifactError ? cause.details : { systemCode: systemErrorCode(cause) }),
    ...details,
    ...(cleanupCause === undefined ? {} : { cleanupFailed: true, cleanupCode: systemErrorCode(cleanupCause) }),
  }, cause);
}

const sameFile = (left: FileIdentity, right: FileIdentity): boolean => left.dev === right.dev && left.ino === right.ino;

export async function fileIdentity(filename: string, path: string): Promise<FileIdentity> {
  await assertSafePath(filename, path);
  const actual = await lstat(filename, { bigint: true });
  if (!actual.isFile()) throw new GeneratedArtifactError(codes.readFailed, { path, reason: 'not-regular-file' });
  return actual;
}

async function verifySource(filename: string, path: string, identity: FileIdentity): Promise<void> {
  if (!sameFile(identity, await fileIdentity(filename, path))) {
    throw new GeneratedArtifactError(codes.durabilityUnknown, { path, reason: 'source-identity-changed' });
  }
}

export async function removeOwnedFile(filename: string, path: string, identity: FileIdentity): Promise<void> {
  await verifySource(filename, path, identity);
  await unlink(filename);
}

async function syncPublishedFile(filename: string, path: string, identity: FileIdentity): Promise<void> {
  await assertSafePath(filename, path);
  const handle = await open(filename, 'r+');
  let cause: unknown;
  try {
    const actual = await handle.stat({ bigint: true });
    if (!actual.isFile() || !sameFile(actual, identity)) {
      throw new GeneratedArtifactError(codes.durabilityUnknown, { reason: 'published-identity-changed' });
    }
    await handle.sync();
  } catch (error) { cause = error; }
  try { await handle.close(); } catch (error) { cause = failure(cause ?? error, { closeFailed: true }); }
  if (cause !== undefined) throw cause;
}

interface DurableInstallation {
  readonly source: string;
  readonly identity: FileIdentity;
  readonly target: string;
  readonly path: string;
  readonly mode: DurableArtifactPublicationOptions['mode'];
  /** 独占提升在目标目录同步后才移除这个具名的恢复入口。 */
  readonly stagedPath?: string;
  /** 私有名称一旦被移走，后续错误处理须放弃对该名称的清理权。 */
  privateNameReleased?(): void;
}

export async function installDurableFile(backend: DurableDirectoryBackend, installation: DurableInstallation): Promise<void> {
  const { source, identity, target, path, mode, stagedPath } = installation;
  const parent = dirname(target), sourceParent = dirname(source);
  let stage = 'prepare', attempted = false;
  try {
    await assertSafePath(target, path);
    await verifySource(source, stagedPath ?? path, identity);
    if (stagedPath !== undefined && mode === 'replace') {
      // 不同的硬链接或 Windows 名称别名可能指向同一文件，rename 此时无法保证移走来源。
      try {
        if (sameFile(await lstat(target, { bigint: true }), identity)) {
          throw new GeneratedArtifactError(codes.pathConflict, { reason: 'same-file' });
        }
      } catch (error) { if (systemErrorCode(error) !== 'ENOENT') throw error; }
    }
    stage = 'publish';
    attempted = true;
    try {
      if (mode === 'exclusive') await link(source, target);
      else { await rename(source, target); installation.privateNameReleased?.(); }
    } catch (error) {
      if (mode === 'exclusive' && systemErrorCode(error) === 'EEXIST') {
        attempted = false;
        throw new GeneratedArtifactError(codes.destinationOccupied, { path });
      }
      throw error;
    }
    stage = 'published-content-sync';
    await syncPublishedFile(target, path, identity);
    if (mode === 'exclusive' && stagedPath === undefined) {
      stage = 'pending-remove';
      await removeOwnedFile(source, path, identity);
      installation.privateNameReleased?.();
    }
    stage = 'published-directory-sync';
    await backend.syncDirectory(parent);
    if (stagedPath !== undefined) {
      if (mode === 'exclusive') {
        stage = 'staged-remove';
        await removeOwnedFile(source, stagedPath, identity);
      }
      if (mode === 'exclusive' || sourceParent !== parent) {
        stage = 'source-directory-sync';
        await backend.syncDirectory(sourceParent);
      }
    }
  } catch (cause) {
    throw failure(cause, { path, stage, publication: attempted ? 'unknown' : 'not-published', durability: 'unknown' });
  }
}
