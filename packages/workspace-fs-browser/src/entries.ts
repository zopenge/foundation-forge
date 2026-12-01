import { WorkspaceError, normalizeWorkspacePath } from '@openge/forge-workspace-fs';
import type { Requests } from './database.js';

interface Directory { readonly kind: 'directory'; readonly path: string; readonly parent?: string }
interface File { readonly kind: 'file'; readonly path: string; readonly parent: string; readonly size: number; readonly digest: string }
export type Entry = Directory | File;
export const parentPath = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

export function decodeEntry(path: string, value: unknown): Entry {
  if (!value || typeof value !== 'object' || !('kind' in value) || !('path' in value) || value.path !== path) throw new WorkspaceError('CORRUPT_DATA');
  if (path === '/') {
    if (value.kind === 'directory' && !('parent' in value)) return { path, kind: 'directory' };
    throw new WorkspaceError('CORRUPT_DATA');
  }
  const parent = parentPath(path);
  if (!('parent' in value) || value.parent !== parent) throw new WorkspaceError('CORRUPT_DATA');
  if (value.kind === 'directory') return { path, parent, kind: 'directory' };
  if (value.kind === 'file' && 'size' in value && typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0
    && 'digest' in value && typeof value.digest === 'string' && /^[\da-f]{64}$/.test(value.digest)) {
    return { path, parent, kind: 'file', size: value.size, digest: value.digest };
  }
  throw new WorkspaceError('CORRUPT_DATA');
}

export interface PathEntry { readonly path: string; readonly entry: Entry | undefined }

/** 在同一个原生事务内读取路径的各级元数据，回调仍处于最后一个请求的成功事件中。 */
export function lookupPath<T>(requests: Requests<T>, path: string, next: (chain: PathEntry[]) => void) {
  const paths = ['/'];
  if (path !== '/') {
    let current = '';
    for (const part of path.slice(1).split('/')) { current += '/' + part; paths.push(current); }
  }
  const store = requests.transaction.objectStore('entries');
  const chain = new Array<PathEntry>(paths.length);
  let remaining = paths.length;
  paths.forEach((key, index) => requests.after(store.get(key), value => {
    chain[index] = { path: key, entry: value === undefined ? undefined : decodeEntry(key, value) };
    if (--remaining !== 0) return;
    if (!chain[0]?.entry) throw new WorkspaceError('CORRUPT_DATA');
    for (let i = 1; i < chain.length; i++) {
      if (chain[i]?.entry && chain[i - 1]?.entry?.kind !== 'directory') throw new WorkspaceError('CORRUPT_DATA');
    }
    next(chain);
  }));
}

export function destination(chain: PathEntry[], allowMissingParent = false): Entry | undefined {
  for (const { entry } of chain.slice(0, -1)) {
    if (!entry) { if (allowMissingParent) return; throw new WorkspaceError('NOT_FOUND'); }
    if (entry.kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
  }
  return chain.at(-1)?.entry;
}

export function required(chain: PathEntry[]): Entry {
  const entry = destination(chain);
  if (!entry) throw new WorkspaceError('NOT_FOUND');
  return entry;
}

export interface DirectoryLimits { readonly maxListEntries: number; readonly maxListNameBytes: number }

function nameBytes(name: string, remaining: number) {
  let bytes = 0;
  for (const character of name) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > remaining) throw new WorkspaceError('METADATA_LIMIT');
  }
  return bytes;
}

/** 逐级检查列举目标，内存中只保留当前一级元数据。 */
export function visitDirectory<T>(requests: Requests<T>, path: string, found: () => void) {
  const store = requests.transaction.objectStore('entries');
  function visit(key: string) {
    requests.after(store.get(key), value => {
      if (value === undefined) throw new WorkspaceError(key === '/' ? 'CORRUPT_DATA' : 'NOT_FOUND');
      if (decodeEntry(key, value).kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
      if (key === path) { found(); return; }
      const separator = path.indexOf('/', key === '/' ? 1 : key.length + 1);
      visit(separator < 0 ? path : path.slice(0, separator));
    });
  }
  visit('/');
}

export function children<T>(requests: Requests<T>, directory: string, limits: DirectoryLimits,
  next: (name: string, entry: Entry) => void, finish: () => void) {
  const store = requests.transaction.objectStore('entries');
  const index = store.index('parent');
  const prefix = directory === '/' ? '/' : directory + '/';
  requests.after(index.count(directory), count => {
    if (count > limits.maxListEntries) throw new WorkspaceError('METADATA_LIMIT');
    let remaining = limits.maxListNameBytes;
    requests.after(index.openKeyCursor(directory), cursor => {
      if (!cursor) { finish(); return; }
      const key = cursor.primaryKey;
      if (typeof key !== 'string' || !key.startsWith(prefix) || key.length <= prefix.length) throw new WorkspaceError('CORRUPT_DATA');
      if (key.length - prefix.length > remaining) throw new WorkspaceError('METADATA_LIMIT');
      const name = key.slice(prefix.length);
      remaining -= nameBytes(name, remaining);
      if (name.includes('/')) throw new WorkspaceError('CORRUPT_DATA');
      try { if (normalizeWorkspacePath(key) !== key) throw new WorkspaceError('CORRUPT_DATA'); }
      catch { throw new WorkspaceError('CORRUPT_DATA'); }
      requests.after(store.get(key), value => {
        next(name, decodeEntry(key, value));
        cursor.continue();
      });
    });
  });
}
