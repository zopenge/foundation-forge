import { WorkspaceError, type WorkspaceBackend, type WorkspaceEntryKind } from '../contracts.js';
import { WorkspaceBase } from '../workspace.js';

export interface MemoryWorkspaceOptions {
  readonly label?: string;
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
}
type Entry = { kind: 'file'; bytes: Uint8Array } | Directory;
interface Directory { kind: 'directory'; children: Map<string, Entry> }
const directory = (): Directory => ({ kind: 'directory', children: new Map() });
const segments = (path: string) => path === '/' ? [] : path.slice(1).split('/');

function memoryBackend(quota: number | null): WorkspaceBackend {
  const root = directory();
  let used = 0;
  function find(parts: string[]): Entry {
    let entry: Entry = root;
    for (const part of parts) {
      if (entry.kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
      const next: Entry | undefined = entry.children.get(part);
      if (!next) throw new WorkspaceError('NOT_FOUND');
      entry = next;
    }
    return entry;
  }
  function parentOf(path: string) {
    const parts = segments(path);
    const name = parts.pop();
    if (name === undefined) throw new WorkspaceError('INVALID_PATH');
    const parent = find(parts);
    if (parent.kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
    return { children: parent.children, name };
  }
  return {
    async read(path) {
      const entry = find(segments(path));
      if (entry.kind !== 'file') throw new WorkspaceError('IS_DIRECTORY');
      return entry.bytes.slice();
    },
    async write(path, bytes) {
      const { children, name } = parentOf(path);
      const old = children.get(name);
      if (old?.kind === 'directory') throw new WorkspaceError('IS_DIRECTORY');
      const remaining = used - (old?.bytes.byteLength ?? 0);
      if (quota !== null && bytes.byteLength > quota - remaining) throw new WorkspaceError('QUOTA_EXCEEDED');
      children.set(name, { kind: 'file', bytes });
      used = remaining + bytes.byteLength;
    },
    async mkdir(path, recursive) {
      let current = root;
      const parts = segments(path);
      for (const [index, name] of parts.entries()) {
        const last = index === parts.length - 1;
        const existing = current.children.get(name);
        if (existing) {
          if (last && (!recursive || existing.kind === 'file')) throw new WorkspaceError('ALREADY_EXISTS');
          if (existing.kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
          current = existing;
        } else {
          if (!last && !recursive) throw new WorkspaceError('NOT_FOUND');
          const next = directory(); current.children.set(name, next); current = next;
        }
      }
    },
    async remove(path, recursive, force) {
      let location: ReturnType<typeof parentOf>;
      try { location = parentOf(path); }
      catch (error) { if (force && error instanceof WorkspaceError && error.code === 'NOT_FOUND') return; throw error; }
      const entry = location.children.get(location.name);
      if (!entry) { if (force) return; throw new WorkspaceError('NOT_FOUND'); }
      if (entry.kind === 'directory' && entry.children.size && !recursive) throw new WorkspaceError('DIRECTORY_NOT_EMPTY');
      const pending: Entry[] = [entry];
      let current: Entry | undefined;
      while ((current = pending.pop()) !== undefined) {
        if (current.kind === 'file') used -= current.bytes.byteLength;
        else for (const child of current.children.values()) pending.push(child);
      }
      location.children.delete(location.name);
    },
    async stat(path): Promise<WorkspaceEntryKind> { return find(segments(path)).kind; },
    async list(path) {
      const entry = find(segments(path));
      if (entry.kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
      return Array.from(entry.children, ([name, value]) => ({ name, kind: value.kind }));
    },
    async close() { root.children.clear(); used = 0; },
  };
}

export function createMemoryWorkspace(options: MemoryWorkspaceOptions = {}): WorkspaceBase {
  const maxFileBytes = options.maxFileBytes ?? null, quotaBytes = options.maxBytes ?? null;
  for (const value of [maxFileBytes, quotaBytes]) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new WorkspaceError('INVALID_OPTIONS');
  }
  const label = options.label;
  if (label !== undefined && typeof label !== 'string') throw new WorkspaceError('INVALID_OPTIONS');
  return new WorkspaceBase({
    synchronous: false, persistence: 'memory', maxFileBytes, quotaBytes, ...(label === undefined ? {} : { label }),
  }, async () => memoryBackend(quotaBytes));
}
