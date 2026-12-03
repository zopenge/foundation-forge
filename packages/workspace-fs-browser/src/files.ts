import { WorkspaceError, type WorkspaceBackend, type WorkspaceEntryKind } from '@openge/forge-workspace-fs';
import { calculateBytesIntegrity } from '@openge/forge-artifact-integrity';
import { children, destination, lookupPath, parentPath, required, visitDirectory, type DirectoryLimits } from './entries.js';
import type { WorkspaceDatabase } from './database.js';

export function workspaceFiles(db: WorkspaceDatabase, limits: DirectoryLimits): WorkspaceBackend {
  return {
    async read(path) {
      const snapshot = await db.run<{ bytes: Uint8Array; digest: string }>('readonly', true, requests => lookupPath(requests, path, chain => {
        const entry = required(chain);
        if (entry.kind !== 'file') throw new WorkspaceError('IS_DIRECTORY');
        requests.after(requests.transaction.objectStore('contents').get(path), value => {
          if (!(value instanceof Uint8Array) || value.byteLength !== entry.size) throw new WorkspaceError('CORRUPT_DATA');
          requests.finish({ bytes: value, digest: entry.digest });
        });
      }));
      const integrity = await calculateBytesIntegrity(snapshot.bytes);
      if (integrity.sha256 !== snapshot.digest) throw new WorkspaceError('CORRUPT_DATA');
      return snapshot.bytes;
    },
    async write(path, bytes) {
      const integrity = await calculateBytesIntegrity(bytes);
      return db.run<undefined>('readwrite', true, requests => lookupPath(requests, path, chain => {
        if (destination(chain)?.kind === 'directory') throw new WorkspaceError('IS_DIRECTORY');
        const tx = requests.transaction;
        tx.objectStore('entries').put({ path, parent: parentPath(path), kind: 'file', size: integrity.byteLength, digest: integrity.sha256 });
        tx.objectStore('contents').put(bytes, path);
        requests.finish(undefined);
      }));
    },
    mkdir(path, recursive) {
      return db.run<undefined>('readwrite', false, requests => lookupPath(requests, path, chain => {
        const store = requests.transaction.objectStore('entries');
        for (const { path: part, entry } of chain) {
          const last = part === path;
          if (entry) {
            if (last && (!recursive || entry.kind === 'file')) throw new WorkspaceError('ALREADY_EXISTS');
            if (entry.kind !== 'directory') throw new WorkspaceError('NOT_DIRECTORY');
          } else {
            if (!last && !recursive) throw new WorkspaceError('NOT_FOUND');
            store.add({ path: part, parent: parentPath(part), kind: 'directory' });
          }
        }
        requests.finish(undefined);
      }));
    },
    remove(path, recursive, force) {
      return db.run<undefined>('readwrite', true, requests => lookupPath(requests, path, chain => {
        const entry = destination(chain, force);
        if (!entry) { if (!force) throw new WorkspaceError('NOT_FOUND'); requests.finish(undefined); return; }
        const tx = requests.transaction;
        const remove = () => {
          for (const storeName of ['entries', 'contents']) {
            const store = tx.objectStore(storeName);
            store.delete(path);
            // '/' 的下一个 UTF-16 码元是 '0'，开区间上界精确排除同前缀的兄弟项。
            if (entry.kind === 'directory' && recursive) store.delete(IDBKeyRange.bound(path + '/', path + '0', false, true));
          }
          requests.finish(undefined);
        };
        if (entry.kind === 'directory' && !recursive) {
          requests.after(tx.objectStore('entries').index('parent').getKey(path), key => {
            if (key !== undefined) throw new WorkspaceError('DIRECTORY_NOT_EMPTY');
            remove();
          });
        } else remove();
      }));
    },
    stat(path) { return db.run<WorkspaceEntryKind>('readonly', false, requests => lookupPath(requests, path, chain => requests.finish(required(chain).kind))); },
    list(path) {
      return db.run('readonly', false, requests => visitDirectory(requests, path, () => {
        const entries: Array<{ name: string; kind: WorkspaceEntryKind }> = [];
        children(requests, path, limits, (name, child) => { entries.push({ name, kind: child.kind }); }, () => requests.finish(entries));
      }));
    },
    async close() { db.close(); },
  };
}
