import type { BigIntStats } from 'node:fs';
import { mkdir, rmdir, unlink } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { WorkspaceBase, WorkspaceError, type WorkspaceBackend } from '@openge/forge-workspace-fs';
import { readDiskFile, writeDiskFile } from './disk-files.js';
import { DiskScope, directoryEntries, diskFailure, requireEntry, sameEntry, systemCode } from './disk-paths.js';

export interface NodeWorkspaceOptions { readonly rootDirectory: string }

async function createDirectory(scope: DiskScope, path: string, recursive: boolean): Promise<void> {
  const target = await scope.inspect(path);
  if (target.stats) {
    if (recursive && target.stats.isDirectory()) return;
    throw new WorkspaceError('ALREADY_EXISTS');
  }
  await mkdir(target.filename, { recursive, mode: 0o700 });
  if (!requireEntry(await scope.inspect(path)).isDirectory()) throw new WorkspaceError('NOT_DIRECTORY');
}

async function removePath(scope: DiskScope, path: string, recursive: boolean, force: boolean): Promise<void> {
  const pending = [path], plan: { path: string; identity: BigIntStats }[] = [];
  while (pending.length) {
    const current = pending.pop();
    if (current === undefined) break;
    const entry = await scope.inspect(current);
    if (!entry.stats && force) continue;
    const identity = requireEntry(entry);
    plan.push({ path: current, identity });
    if (recursive && identity.isDirectory()) {
      const children = await directoryEntries(scope, current, entry);
      for (const child of children) pending.push(current + '/' + child.name);
    }
  }
  // 先预检整棵子树，再按子项优先顺序删除；每次删除都重新核对父目录链和文件身份。
  for (const item of plan.reverse()) {
    const entry = await scope.inspect(item.path);
    if (!entry.stats && force) continue;
    if (!sameEntry(item.identity, requireEntry(entry))) throw new WorkspaceError('UNSAFE_PATH');
    try {
      if (item.identity.isDirectory()) await rmdir(entry.filename);
      else await unlink(entry.filename);
    } catch (cause) {
      if (item.identity.isDirectory() && systemCode(cause) === 'EEXIST') throw new WorkspaceError('DIRECTORY_NOT_EMPTY');
      if (!force || systemCode(cause) !== 'ENOENT') throw cause;
    }
  }
}

function diskBackend(scope: DiskScope): WorkspaceBackend {
  return {
    read: path => readDiskFile(scope, path).catch(diskFailure),
    write: (path, bytes) => writeDiskFile(scope, path, bytes).catch(diskFailure),
    mkdir: (path, recursive) => createDirectory(scope, path, recursive).catch(diskFailure),
    remove: (path, recursive, force) => removePath(scope, path, recursive, force).catch(diskFailure),
    stat: path => scope.inspect(path).then(entry => requireEntry(entry).isDirectory() ? 'directory' : 'file').catch(diskFailure),
    list: path => directoryEntries(scope, path).catch(diskFailure),
    async close() {},
  };
}

export function createNodeWorkspace(options: NodeWorkspaceOptions): WorkspaceBase {
  const directory = options?.rootDirectory;
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw new WorkspaceError('INVALID_OPTIONS');
  const root = resolve(directory);
  return new WorkspaceBase({ synchronous: false, persistence: 'persistent', maxFileBytes: null, quotaBytes: null },
    () => DiskScope.open(root).then(diskBackend).catch(diskFailure));
}
