import { WorkspaceError } from '@openge/forge-workspace-fs';
import type { WorkspaceDatabase, Requests } from '../database.js';
import { destination, lookupPath, parentPath, required } from '../entries.js';
import type { OpfsFileInfo } from './contracts.js';

export interface Revision {
  readonly id: string;
  readonly parts: OpfsFileInfo[];
}
export interface Committed extends Revision, OpfsFileInfo {}

const draft = (path: string) => 'draft:' + path;
const retired = (id: string) => 'retired:' + id;
const content = <T>(requests: Requests<T>) => requests.transaction.objectStore('contents');
export const partBytes = 1024 * 1024;
export const maxParts = 65_536;
const revisionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function revision(value: unknown, path: string): Revision {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string'
    || !revisionId.test(value.id)
    || !('path' in value) || value.path !== path
    || !('parts' in value) || !Array.isArray(value.parts) || value.parts.length > maxParts) {
    throw new WorkspaceError('CORRUPT_DATA');
  }
  for (const item of value.parts) {
    if (!item || !Number.isSafeInteger(item.byteLength) || item.byteLength < 1 || item.byteLength > partBytes
      || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new WorkspaceError('CORRUPT_DATA');
  }
  return { id: value.id, parts: value.parts };
}

function retire(store: IDBObjectStore, path: string, value: unknown) {
  const { id } = revision(value, path);
  store.put(true, retired(id));
}

function ensureCurrent<T>(requests: Requests<T>, path: string, id: string, proceed: (store: IDBObjectStore) => void) {
  const store = content(requests);
  requests.after(store.get(draft(path)), current => {
    if (!current || revision(current, path).id !== id) throw new WorkspaceError('WORKSPACE_STALE');
    proceed(store);
  });
}

/** OPFS 只保存不可变块。目录、版本指针、检查点和待回收标记在同一事务内更新。 */
export class Catalog {
  constructor(private readonly db: WorkspaceDatabase) {}

  committed(path: string) {
    return this.db.run<Committed>('readonly', true, requests => lookupPath(requests, path, chain => {
      const entry = required(chain);
      if (entry.kind !== 'file') throw new WorkspaceError('IS_DIRECTORY');
      requests.after(content(requests).get(path), record => {
        const file = revision(record, path);
        if (entry.size !== file.parts.reduce((sum, part) => sum + part.byteLength, 0)) throw new WorkspaceError('CORRUPT_DATA');
        requests.finish({ ...file, byteLength: entry.size, sha256: entry.digest });
      });
    }));
  }

  begin(path: string, resume: boolean) {
    return this.db.run<Revision>('readwrite', true, requests => lookupPath(requests, path, chain => {
      if (destination(chain)?.kind === 'directory') throw new WorkspaceError('IS_DIRECTORY');
      const store = content(requests);
      requests.after(store.get(draft(path)), previous => {
        if (previous !== undefined) {
          if (resume) { requests.finish(revision(previous, path)); return; }
          retire(store, path, previous);
        }
        const fresh = { path, id: crypto.randomUUID(), parts: [] };
        store.put(fresh, draft(path));
        requests.finish(fresh);
      });
    }));
  }

  save(path: string, current: Revision, check: () => void) {
    return this.db.run<undefined>('readwrite', true, requests => ensureCurrent(requests, path, current.id, store => {
      check();
      store.put({ path, id: current.id, parts: current.parts }, draft(path));
      requests.finish(undefined);
    }));
  }

  publish(path: string, current: Revision, info: OpfsFileInfo, check: () => void) {
    return this.db.run<undefined>('readwrite', true, requests => lookupPath(requests, path, chain => {
      const old = destination(chain);
      if (old?.kind === 'directory') throw new WorkspaceError('IS_DIRECTORY');
      ensureCurrent(requests, path, current.id, store => requests.after(store.get(path), previous => {
        if (old) retire(store, path, previous);
        check();
        requests.transaction.objectStore('entries').put({
          kind: 'file', path, parent: parentPath(path), size: info.byteLength, digest: info.sha256,
        });
        store.put({ path, id: current.id, parts: current.parts }, path);
        store.delete(draft(path));
        requests.finish(undefined);
      }));
    }));
  }

  discard(path: string, current: Revision) {
    return this.db.run<undefined>('readwrite', true, requests => ensureCurrent(requests, path, current.id, store => {
      retire(store, path, { ...current, path, parts: [] });
      store.delete(draft(path));
      requests.finish(undefined);
    }));
  }

  remove(path: string, recursive: boolean, force: boolean) {
    return this.db.run<undefined>('readwrite', true, requests => lookupPath(requests, path, chain => {
      const entry = destination(chain, force);
      if (!entry && !force) throw new WorkspaceError('NOT_FOUND');
      const entries = requests.transaction.objectStore('entries');
      const store = content(requests);
      const erase = () => {
        entries.delete(path);
        const range = (key: string) => IDBKeyRange.bound(key + '/', key + '0', false, true);
        if (entry?.kind === 'directory') entries.delete(range(path));
        for (const prefix of ['', 'draft:']) {
          const key = prefix + path;
          const sweep = (match: IDBKeyRange) => requests.after(store.openCursor(match), cursor => {
            if (!cursor) return;
            if (typeof cursor.key !== 'string') throw new WorkspaceError('CORRUPT_DATA');
            retire(store, cursor.key.slice(prefix.length), cursor.value);
            cursor.delete();
            cursor.continue();
          });
          sweep(IDBKeyRange.only(key));
          if (entry?.kind === 'directory') sweep(range(key));
        }
        requests.finish(undefined);
      };
      if (entry?.kind !== 'directory' || recursive) { erase(); return; }
      requests.after(entries.index('parent').getKey(path), key => {
        if (key !== undefined) throw new WorkspaceError('DIRECTORY_NOT_EMPTY');
        erase();
      });
    }));
  }

  retired() {
    return this.db.run<string[]>('readonly', true, requests => {
      requests.after(content(requests).getAllKeys(IDBKeyRange.bound('retired:', 'retired;', false, true), 64), keys => {
        requests.finish(keys.map(key => {
          const id = typeof key === 'string' ? key.slice('retired:'.length) : '';
          if (!revisionId.test(id)) throw new WorkspaceError('CORRUPT_DATA');
          return id;
        }));
      });
    });
  }

  collected(ids: string[]) {
    return this.db.run<undefined>('readwrite', true, requests => {
      for (const id of ids) content(requests).delete(retired(id));
      requests.finish(undefined);
    });
  }
}
