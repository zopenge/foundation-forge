import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { generatedArtifactErrorCodes as codes } from '../contracts.js';
import { GeneratedArtifactError } from '../errors.js';
import type { DurableArtifactPublicationOptions, DurableStagedArtifact } from './durable-contracts.js';
import { failure, installDurableFile, removeOwnedFile, type DurableDirectoryBackend, type FileIdentity } from './durable-publication.js';
import { systemErrorCode } from './safe-target.js';

export function copyArtifactBytes(content: Uint8Array, path: string): Uint8Array {
  if (!(content instanceof Uint8Array)) throw new GeneratedArtifactError(codes.invalidContent, { path });
  try { return new Uint8Array(content); }
  catch (cause) { throw new GeneratedArtifactError(codes.invalidContent, { path }, cause); }
}

/** 此内部写端只接收已经快照并由调用方串行提交的块。 */
export async function openPendingFile(backend: DurableDirectoryBackend, target: string, path: string,
  mode: DurableArtifactPublicationOptions['mode'], operation: string): Promise<DurableStagedArtifact> {
  const parent = dirname(target), source = join(parent, 'forge-publish-' + randomUUID() + '.tmp');
  const beforePublication = (stage: string) => ({ path, operation, stage, publication: 'not-published', durability: 'unknown' });
  let handle;
  try { handle = await open(source, 'wx', 0o600); }
  catch (cause) { throw failure(cause, beforePublication('write')); }
  let identity: FileIdentity;
  try { identity = await handle.stat({ bigint: true }); }
  catch (cause) {
    // 身份不可读时无法安全按名称清理，保留实际名称以便恢复。
    let cleanupCause: unknown = new GeneratedArtifactError(codes.durabilityUnknown, { reason: 'private-identity-unavailable' });
    try { await handle.close(); } catch (error) { cleanupCause = error; }
    throw failure(cause, { ...beforePublication('write'), pendingName: basename(source) }, cleanupCause);
  }
  let closed = false, ownsName = true;
  const close = async (): Promise<void> => {
    if (!closed) { closed = true; await handle.close(); }
  };
  let cleaning: Promise<void> | undefined;
  const cleanup = (): Promise<void> => cleaning ??= (async () => {
    let closeCause: unknown, removeCause: unknown;
    try { await close(); } catch (error) { closeCause = error; }
    if (ownsName) {
      try { await removeOwnedFile(source, path, identity); }
      catch (error) { if (systemErrorCode(error) !== 'ENOENT') removeCause = error; }
    }
    if (closeCause !== undefined) throw failure(closeCause, { closeFailed: true }, removeCause);
    if (removeCause !== undefined) throw removeCause;
  })();
  const abandon = async (cause: unknown): Promise<never> => {
    let cleanupCause: unknown;
    try { await cleanup(); } catch (error) { cleanupCause = error; }
    throw failure(cause, { path, operation, ...(cleanupCause === undefined ? {} : { pendingName: basename(source) }) }, cleanupCause);
  };
  return {
    write: async snapshot => {
      try { await handle.writeFile(snapshot); }
      catch (cause) { await abandon(failure(cause, beforePublication('write'))); }
    },
    seal: async () => {
      let stage = 'content-sync';
      try {
        await handle.sync();
        stage = 'content-close';
        await close();
      } catch (cause) { return abandon(failure(cause, beforePublication(stage))); }
      try { await installDurableFile(backend, { source, identity, target, path, mode, privateNameReleased: () => { ownsName = false; } }); }
      catch (cause) { await abandon(cause); }
    },
    discard: async () => {
      try { await cleanup(); await backend.syncDirectory(parent); }
      catch (cause) { throw failure(cause, { ...beforePublication('discard'), pendingName: basename(source) }, cause); }
    },
  };
}

export function stagedWriter(file: DurableStagedArtifact, path: string): DurableStagedArtifact {
  let writing: Promise<void> | undefined, writeFailure: unknown;
  let ending: { kind: 'seal' | 'discard'; result: Promise<void> } | undefined;
  const invalid = (reason: string) => new GeneratedArtifactError(codes.invalidOptions, { path, reason });
  const finish = (kind: 'seal' | 'discard'): Promise<void> => {
    if (ending) return ending.kind === kind ? ending.result : Promise.reject(invalid('writer-finished'));
    const result = (async () => {
      if (kind === 'discard') {
        // 写入失败已由写端报告；丢弃确认自己的清理结果。
        await writing?.catch(() => {});
        await file.discard();
      } else {
        await writing;
        if (writeFailure !== undefined) throw writeFailure;
        await file.seal();
      }
    })();
    ending = { kind, result };
    return result;
  };
  return {
    write: async chunk => {
      if (ending) throw invalid('writer-finished');
      if (writing) throw invalid('write-in-progress');
      if (writeFailure !== undefined) throw writeFailure;
      const snapshot = copyArtifactBytes(chunk, path);
      writing = file.write(snapshot).catch(cause => { writeFailure = cause; throw cause; })
        .finally(() => { writing = undefined; });
      return writing;
    },
    seal: () => finish('seal'),
    discard: () => finish('discard'),
  };
}
