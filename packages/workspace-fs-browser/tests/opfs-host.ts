import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { vi } from 'vitest';

/** 故障注入仅替换原生边界。测试仍通过公开入口并执行真实路径检查和 IndexedDB 事务。 */
export function installOpfsHost() {
  const dirs = new Set<string>();
  const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
  const locks = new Map<string, LockMode[]>();
  const faults: { write?: DOMException; close?: DOMException; remove?: DOMException; beforeRead?: () => void } = {};
  const missing = () => { throw new DOMException('missing', 'NotFoundError'); };
  const directory = (path: string) => ({
    async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions): Promise<object> {
      const key = path + name + '/';
      if (!dirs.has(key) && !options?.create) missing();
      dirs.add(key);
      return directory(key);
    },
    async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
      const key = path + name;
      if (!bytes.has(key)) {
        if (!options?.create) missing();
        bytes.set(key, new Uint8Array(0));
      }
      return {
        async getFile() {
          faults.beforeRead?.();
          const data = bytes.get(key);
          if (!data) return missing();
          return new File([data], name);
        },
        async createWritable() {
          let staged: Uint8Array<ArrayBuffer> | undefined;
          return {
            async write(data: Uint8Array) {
              if (faults.write) throw faults.write;
              staged = new Uint8Array(data);
            },
            async close() {
              if (faults.close) throw faults.close;
              if (staged) bytes.set(key, staged);
            },
            async abort() { staged = undefined; },
          };
        },
      };
    },
    async *keys() {
      for (const key of bytes.keys()) if (key.startsWith(path)) yield key.slice(path.length);
    },
    async removeEntry(name: string, options?: FileSystemRemoveOptions) {
      if (faults.remove) throw faults.remove;
      const key = path + name;
      if (bytes.delete(key)) return;
      if (!options?.recursive || !dirs.delete(key + '/')) missing();
      for (const child of bytes.keys()) if (child.startsWith(key + '/')) bytes.delete(child);
    },
  });
  const storage = { getDirectory: async () => directory('') };
  const manager = {
    async request<T>(name: string, options: LockOptions, granted: LockGrantedCallback<T>) {
      const held = locks.get(name) ?? [];
      const mode = options.mode ?? 'exclusive';
      if (options.ifAvailable && held.length && (held.includes('exclusive') || mode === 'exclusive')) return granted(null);
      held.push(mode);
      locks.set(name, held);
      try { return await granted({ name, mode }); }
      finally {
        held.splice(held.indexOf(mode), 1);
        if (!held.length) locks.delete(name);
      }
    },
  };
  const database = new IDBFactory();
  vi.stubGlobal('indexedDB', database);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('navigator', { locks: manager, storage });
  return { bytes, locks, faults, database, storage };
}
