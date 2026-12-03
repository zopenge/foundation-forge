import { lstat, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { generatedArtifactErrorCodes as codes } from '../contracts.js';
import { GeneratedArtifactError } from '../errors.js';
import { validateArtifactPath } from '../plan.js';
import type { DurableArtifactPublicationOptions, DurableArtifactStagingFilesystem, DurableStagedArtifact } from './durable-contracts.js';
import { failure, fileIdentity, installDurableFile, type DurableDirectoryBackend } from './durable-publication.js';
import { copyArtifactBytes, openPendingFile, stagedWriter } from './durable-staging.js';
import { assertSafePath, systemErrorCode, targetPath } from './safe-target.js';

function rootAndTarget(rootDirectory: string, path: string, allowRoot = false): { root: string; target: string } {
  if (typeof rootDirectory !== 'string' || !isAbsolute(rootDirectory)) throw new GeneratedArtifactError(codes.rootNotAbsolute);
  if (!allowRoot || path !== '') validateArtifactPath(path);
  const root = resolve(rootDirectory);
  return { root, target: allowRoot && path === '' ? root : targetPath(root, path) };
}

async function requireRoot(root: string, path: string): Promise<void> {
  await assertSafePath(root, path, true);
  if (!(await lstat(root)).isDirectory()) throw new GeneratedArtifactError(codes.readFailed, { path, stage: 'root-not-directory' });
}

function publicationMode(options: DurableArtifactPublicationOptions, path: string): DurableArtifactPublicationOptions['mode'] {
  const mode = options?.mode;
  if (mode !== 'exclusive' && mode !== 'replace') throw new GeneratedArtifactError(codes.invalidOptions, { path });
  return mode;
}

export function createDurableArtifactFilesystem(backend: DurableDirectoryBackend): DurableArtifactStagingFilesystem {
  const directories = async (root: string, target: string, logicalPath: string): Promise<void> => {
    await requireRoot(root, logicalPath);
    // 先确认持久根上的平台/权限能力，避免不支持的平台先创建一条未确认的目录链。
    await backend.syncDirectory(root);
    if (target === root) return;
    const segments: string[] = [];
    let current = target;
    while (current !== root) { segments.unshift(current); current = dirname(current); }
    for (const directory of segments) {
      await assertSafePath(directory, logicalPath, true);
      try { await mkdir(directory, { mode: 0o700 }); }
      catch (error) { if (systemErrorCode(error) !== 'EEXIST') throw error; }
      await assertSafePath(directory, logicalPath, true);
      // EEXIST 亦同步：上次失败可能已建目录但尚未确认父目录项持久。
      await backend.syncDirectory(directory);
      await backend.syncDirectory(dirname(directory));
    }
  };
  const pendingFile = async (rootDirectory: string, path: string, mode: DurableArtifactPublicationOptions['mode'],
    operation: string): Promise<DurableStagedArtifact> => {
    let target: string;
    try {
      const location = rootAndTarget(rootDirectory, path);
      target = location.target;
      await directories(location.root, dirname(target), path);
      await assertSafePath(target, path);
    } catch (cause) { throw failure(cause, { path, operation, stage: 'prepare', publication: 'not-published', durability: 'unknown' }); }
    return openPendingFile(backend, target, path, mode, operation);
  };
  return {
    ensureDirectory: async (rootDirectory, path = '') => {
      try {
        const { root, target } = rootAndTarget(rootDirectory, path, true);
        await directories(root, target, path);
      } catch (cause) { throw failure(cause, { path, operation: 'ensure-directory', durability: 'unknown' }); }
    },
    publishBytes: async (rootDirectory, path, content, options) => {
      // 在第一个 await 前冻结输入和模式，调用方后续修改不能改变本次发布。
      const snapshot = copyArtifactBytes(content, path), mode = publicationMode(options, path);
      const file = await pendingFile(rootDirectory, path, mode, 'publish-bytes');
      await file.write(snapshot);
      await file.seal();
    },
    openStagedArtifact: async (rootDirectory, path, options) => {
      const mode = publicationMode(options, path);
      return stagedWriter(await pendingFile(rootDirectory, path, mode, 'stage-artifact'), path);
    },
    promoteStagedArtifact: async (rootDirectory, stagedPath, path, options) => {
      const mode = publicationMode(options, path);
      const operation = 'promote-staged-artifact';
      let installation;
      try {
        const { root, target } = rootAndTarget(rootDirectory, path);
        const { target: source } = rootAndTarget(rootDirectory, stagedPath);
        if (relative(source, target) === '') throw new GeneratedArtifactError(codes.pathConflict, { reason: 'same-path' });
        const identity = await fileIdentity(source, stagedPath);
        await directories(root, dirname(target), path);
        installation = { source, stagedPath, identity, target, path, mode };
      } catch (cause) { throw failure(cause, { path, stagedPath, operation, stage: 'prepare', publication: 'not-published', durability: 'unknown' }); }
      try { await installDurableFile(backend, installation); }
      catch (cause) { throw failure(cause, { path, stagedPath, operation }); }
    },
  };
}
