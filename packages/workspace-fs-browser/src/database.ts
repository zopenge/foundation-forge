import { WorkspaceError, type WorkspaceErrorCode } from '@openge/forge-workspace-fs';

export function storageError(error: unknown, fallback: WorkspaceErrorCode = 'IO_FAILED'): WorkspaceError {
  if (error instanceof WorkspaceError) return error;
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
  if (name === 'QuotaExceededError') return new WorkspaceError('QUOTA_EXCEEDED');
  if (name === 'VersionError' || name === 'InvalidStateError') return new WorkspaceError('WORKSPACE_STALE');
  if (name === 'SecurityError' || name === 'NotAllowedError') return new WorkspaceError('STORAGE_UNAVAILABLE');
  return new WorkspaceError(fallback);
}

export interface Requests<T> {
  readonly transaction: IDBTransaction;
  after<R>(request: IDBRequest<R>, next: (value: R) => void): void;
  finish(value: T): void;
}

function abort(transaction: IDBTransaction) {
  try { transaction.abort(); }
  catch (error) { if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error; }
}

function transactionResult<T>(transaction: IDBTransaction, signal: AbortSignal, work: (requests: Requests<T>) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let result: T, finished = false, failure: WorkspaceError | undefined;
    const cancel = () => { failure = storageError(signal.reason, 'LOCK_UNAVAILABLE'); abort(transaction); };
    const cleanup = () => signal.removeEventListener('abort', cancel);
    const run = (action: () => void) => {
      try { action(); }
      catch (error) { failure = storageError(error); abort(transaction); }
    };
    transaction.oncomplete = () => { cleanup(); if (finished) resolve(result); else reject(new WorkspaceError('IO_FAILED')); };
    transaction.onerror = event => { failure ??= storageError((event.target as IDBRequest).error); };
    transaction.onabort = () => { cleanup(); reject(failure ?? storageError(transaction.error)); };
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) { cancel(); return; }
    run(() => work({
      transaction,
      after(request, next) { request.onsuccess = () => run(() => next(request.result)); },
      finish(value) { finished = true; result = value; },
    }));
  });
}

export class WorkspaceDatabase {
  private readonly lifetime = new AbortController();

  constructor(private readonly db: IDBDatabase, private readonly locks: LockManager) {
    db.onversionchange = () => this.close();
    db.onclose = () => this.close();
  }

  close() {
    this.lifetime.abort(new WorkspaceError('WORKSPACE_STALE'));
    this.db.close();
  }

  async run<T>(mode: 'readonly' | 'readwrite', contents: boolean, work: (requests: Requests<T>) => void): Promise<T> {
    const lifetime = this.lifetime.signal;
    lifetime.throwIfAborted();
    const lease = new AbortController();
    const expire = () => lease.abort(lifetime.reason);
    lifetime.addEventListener('abort', expire, { once: true });
    try {
      return await this.locks.request(this.db.name, { mode: mode === 'readonly' ? 'shared' : 'exclusive', signal: lifetime }, async held => {
        if (!held || lease.signal.aborted) throw new WorkspaceError('LOCK_UNAVAILABLE');
        try {
          const stores = contents ? ['entries', 'contents'] : ['entries'];
          const tx = this.db.transaction(stores, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
          return await transactionResult(tx, lease.signal, work);
        } catch (error) { throw storageError(error); }
      });
    } catch (error) {
      if (lifetime.aborted) throw new WorkspaceError('WORKSPACE_STALE');
      if (error instanceof WorkspaceError) throw error;
      lease.abort(new WorkspaceError('LOCK_UNAVAILABLE'));
      throw new WorkspaceError('LOCK_UNAVAILABLE');
    } finally { lifetime.removeEventListener('abort', expire); }
  }
}

function openSchema(factory: IDBFactory, key: string, lease: AbortSignal): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let abandoned = false;
    const req = factory.open(key, 1);
    req.onblocked = () => { abandoned = true; reject(new WorkspaceError('WORKSPACE_STALE')); };
    req.onerror = () => reject(storageError(req.error, 'STORAGE_UNAVAILABLE'));
    req.onupgradeneeded = () => {
      if (abandoned || lease.aborted) { req.transaction?.abort(); return; }
      const entries = req.result.createObjectStore('entries', { keyPath: 'path' });
      entries.createIndex('parent', 'parent');
      entries.add({ path: '/', kind: 'directory' });
      req.result.createObjectStore('contents');
    };
    req.onsuccess = () => {
      if (abandoned || lease.aborted) { req.result.close(); reject(new WorkspaceError('LOCK_UNAVAILABLE')); }
      else resolve(req.result);
    };
  });
}

async function validateSchema(db: IDBDatabase, lease: AbortSignal) {
  if (!db.objectStoreNames.contains('entries') || !db.objectStoreNames.contains('contents')) throw new WorkspaceError('CORRUPT_DATA');
  const transaction = db.transaction(['entries', 'contents']);
  await transactionResult<undefined>(transaction, lease, requests => {
    const entries = transaction.objectStore('entries');
    if (entries.keyPath !== 'path' || !entries.indexNames.contains('parent') || entries.index('parent').keyPath !== 'parent'
      || transaction.objectStore('contents').keyPath !== null) throw new WorkspaceError('CORRUPT_DATA');
    requests.after(entries.get('/'), root => {
      if (root?.kind !== 'directory' || root.path !== '/' || root.parent !== undefined) throw new WorkspaceError('CORRUPT_DATA');
      requests.finish(undefined);
    });
  });
}

export async function openWorkspaceDatabase(name: string, provider: 'indexeddb' | 'opfs' = 'indexeddb'): Promise<WorkspaceDatabase> {
  let factory: IDBFactory;
  try { factory = globalThis.indexedDB; }
  catch { throw new WorkspaceError('STORAGE_UNAVAILABLE'); }
  if (!factory || typeof globalThis.crypto?.subtle?.digest !== 'function') throw new WorkspaceError('STORAGE_UNAVAILABLE');
  let locks: LockManager;
  try { locks = globalThis.navigator?.locks; }
  catch { throw new WorkspaceError('LOCK_UNAVAILABLE'); }
  if (typeof locks?.request !== 'function') throw new WorkspaceError('LOCK_UNAVAILABLE');
  const key = `@openge/forge-workspace-fs-browser/${provider === 'opfs' ? 'opfs/' : ''}v1:${name}`;
  const lease = new AbortController();
  try {
    return await locks.request(key, { mode: 'exclusive' }, async held => {
      if (!held || lease.signal.aborted) throw new WorkspaceError('LOCK_UNAVAILABLE');
      let db: IDBDatabase | undefined;
      try {
        db = await openSchema(factory, key, lease.signal);
        const session = new WorkspaceDatabase(db, locks);
        await validateSchema(db, lease.signal);
        return session;
      } catch (error) { db?.close(); throw storageError(error, 'STORAGE_UNAVAILABLE'); }
    });
  } catch (error) {
    lease.abort(new WorkspaceError('LOCK_UNAVAILABLE'));
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError('LOCK_UNAVAILABLE');
  }
}
