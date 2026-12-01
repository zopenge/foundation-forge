import type { BigIntStats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, parse, sep } from 'node:path';
import { resolvePathWithinRoot } from '@openge/forge-path-safety/node';
import { normalizeWorkspacePath, WorkspaceError, type WorkspaceEntryKind } from '@openge/forge-workspace-fs';

export const systemCode = (cause: unknown) => cause instanceof Error && 'code' in cause ? cause.code : undefined;
export function diskFailure(cause: unknown): never {
  if (cause instanceof WorkspaceError) throw cause;
  switch (systemCode(cause)) {
    case 'ENOENT': throw new WorkspaceError('NOT_FOUND');
    case 'ENOTDIR': throw new WorkspaceError('NOT_DIRECTORY');
    case 'EISDIR': throw new WorkspaceError('IS_DIRECTORY');
    case 'EEXIST': throw new WorkspaceError('ALREADY_EXISTS');
    case 'ENOTEMPTY': throw new WorkspaceError('DIRECTORY_NOT_EMPTY');
    case 'ELOOP': throw new WorkspaceError('UNSAFE_PATH');
    case 'EDQUOT': case 'ENOSPC': throw new WorkspaceError('QUOTA_EXCEEDED');
    default: throw new WorkspaceError('IO_FAILED');
  }
}

export const sameEntry = (first: BigIntStats, second: BigIntStats): boolean =>
  first.dev === second.dev && first.ino === second.ino;

function entryKind(entry: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): WorkspaceEntryKind {
  if (!entry.isSymbolicLink()) {
    if (entry.isFile()) return 'file';
    if (entry.isDirectory()) return 'directory';
  }
  throw new WorkspaceError('UNSAFE_PATH');
}

async function directoryStat(filename: string): Promise<BigIntStats> {
  const stats = await lstat(filename, { bigint: true });
  if (entryKind(stats) !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
  return stats;
}

async function rootStat(root: string): Promise<BigIntStats> {
  let current = parse(root).root;
  let stats = await directoryStat(current);
  for (const part of root.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    stats = await directoryStat(current);
  }
  return stats;
}

export interface DiskEntry {
  filename: string;
  stats: BigIntStats | undefined;
}

export function requireEntry(entry: DiskEntry): BigIntStats {
  if (!entry.stats) throw new WorkspaceError('NOT_FOUND');
  return entry.stats;
}

export class DiskScope {
  private constructor(private readonly root: string, private readonly identity: BigIntStats) {}
  static async open(root: string): Promise<DiskScope> { return new DiskScope(root, await rootStat(root)); }

  async inspect(path: string): Promise<DiskEntry> {
    const root = await rootStat(this.root);
    if (!sameEntry(root, this.identity)) throw new WorkspaceError('UNSAFE_PATH');
    if (path === '/') return { filename: this.root, stats: root };
    const relative = path.slice(1);
    const filename = resolvePathWithinRoot(this.root, relative);
    let current = this.root;
    let stats = root;
    for (const part of relative.split('/')) {
      if (!stats.isDirectory()) throw new WorkspaceError('NOT_DIRECTORY');
      current = join(current, part);
      try { stats = await lstat(current, { bigint: true }); }
      catch (cause) {
        if (systemCode(cause) === 'ENOENT') return { filename, stats: undefined };
        throw cause;
      }
      entryKind(stats);
    }
    return { filename, stats };
  }
}

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
export async function directoryEntries(scope: DiskScope, path: string, inspected?: DiskEntry): Promise<{ name: string; kind: WorkspaceEntryKind }[]> {
  const directory = inspected ?? await scope.inspect(path), original = requireEntry(directory);
  if (!original.isDirectory()) throw new WorkspaceError('NOT_DIRECTORY');
  const entries = await readdir(directory.filename, { withFileTypes: true, encoding: 'buffer' });
  const current = requireEntry(await scope.inspect(path));
  if (!sameEntry(original, current)) throw new WorkspaceError('UNSAFE_PATH');
  return entries.map(entry => {
    // POSIX 名称可能不是 UTF-8；不能以替换字符访问另一个合法名称。
    let name: string;
    try { name = decoder.decode(entry.name); normalizeWorkspacePath(name); }
    catch { throw new WorkspaceError('UNSAFE_PATH'); }
    return { name, kind: entryKind(entry) };
  });
}
