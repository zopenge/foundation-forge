import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createBrowserWorkspace } from '../src/index.js';
import { verifyWorkspaceFsConformance } from '../../workspace-fs/tests/provider-conformance.js';

const name = 'test-workspace';
let database: IDBFactory;
function opened(request: IDBOpenDBRequest): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function completed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
}
async function activeDatabase() {
  const [info] = await database.databases();
  if (!info?.name || !info.version) throw new Error('Expected one workspace database');
  return { name: info.name, version: info.version };
}
beforeEach(() => {
  database = new IDBFactory();
  vi.stubGlobal('indexedDB', database);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('navigator', { locks: { request: async (name: string, options: LockOptions, action: LockGrantedCallback<unknown>) => action({ name, mode: options.mode ?? 'exclusive' }) } });
});
afterEach(() => vi.unstubAllGlobals());

test('satisfies the shared workspace conformance suite', () => verifyWorkspaceFsConformance(createBrowserWorkspace({name})));

test('reopens persistent bytes with an indexed directory shared by independent workspaces', async () => {
  const writer = createBrowserWorkspace({ name }), sibling = createBrowserWorkspace({ name });
  try {
    await Promise.all([writer.init(), sibling.init()]);
    await writer.promises.mkdir('/a/b', { recursive: true });
    await writer.promises.writeFile('/a/b/hello', '你好');
    expect(await sibling.promises.readFile('/a/b/hello','utf8')).toBe('你好');
    const listing = await sibling.promises.readdir('/a', { withFileTypes: true });
    expect(listing.map(e => [e.name,e.isDirectory()])).toEqual([['b',true]]);
    const input = new Uint8Array([7,8]); const pending = writer.promises.writeFile('/a/b/value',input); input[0]=1; await pending;
    const read = await sibling.promises.readFile('/a/b/value'); read[0]=2;
    expect(await writer.promises.readFile('/a/b/value')).toEqual(new Uint8Array([7,8]));
  } finally { await Promise.all([writer.dispose(),sibling.dispose()]); }
  const reopened = createBrowserWorkspace({ name });
  try { await reopened.init(); expect(await reopened.promises.readFile('/a/b/hello','utf8')).toBe('你好'); }
  finally { await reopened.dispose(); }
});

test('removes exactly one subtree and preserves byte contents on failed mutations', async () => {
  const w = createBrowserWorkspace({ name }); await w.init();
  try {
    await w.promises.mkdir('/a/nested', { recursive: true }); await w.promises.mkdir('/a0');
    await w.promises.writeFile('/a/nested/file','old'); await w.promises.writeFile('/a0/keep','outside');
    await expect(w.promises.rm('/a')).rejects.toMatchObject({ code:'DIRECTORY_NOT_EMPTY' });
    await expect(w.promises.writeFile('/a','bad')).rejects.toMatchObject({ code:'IS_DIRECTORY' });
    await expect(w.promises.stat('/a/nested/file/child')).rejects.toMatchObject({ code:'NOT_DIRECTORY' });
    await expect(w.promises.readdir('/a/nested/file')).rejects.toMatchObject({ code:'NOT_DIRECTORY' });
    await expect(w.promises.mkdir('/a/nested/file',{ recursive:true })).rejects.toMatchObject({ code:'ALREADY_EXISTS' });
    await expect(w.promises.mkdir('/a/nested')).rejects.toMatchObject({ code:'ALREADY_EXISTS' });
    await expect(w.promises.mkdir('/absent/child')).rejects.toMatchObject({ code:'NOT_FOUND' });
    await expect(w.promises.readFile('/a')).rejects.toMatchObject({ code:'IS_DIRECTORY' });
    await expect(w.promises.rm('/a/nested/file/child',{force:true})).rejects.toMatchObject({ code:'NOT_DIRECTORY' });
    expect(await w.promises.readFile('/a/nested/file','utf8')).toBe('old');
    await w.promises.rm('/a',{recursive:true}); await w.promises.rm('/missing/child',{force:true});
    expect(await w.promises.readdir('/')).toEqual(['a0']); expect(await w.promises.readFile('/a0/keep','utf8')).toBe('outside');
  } finally { await w.dispose(); }
});

test('a version change releases the connection and fences the stale workspace', async () => {
  const w = createBrowserWorkspace({name}); await w.init();
  try {
    await w.promises.writeFile('/original','saved');
    const info = await activeDatabase();
    const newer = await opened(database.open(info.name, info.version + 1)); newer.close();
    await expect(w.promises.writeFile('/original','late')).rejects.toMatchObject({code:'WORKSPACE_STALE'});
    const stale = createBrowserWorkspace({name});
    try { await expect(stale.init()).rejects.toMatchObject({code:'WORKSPACE_STALE'}); } finally { await stale.dispose(); }
  } finally { await w.dispose(); }
});

test('distinguishes missing paths from missing or altered committed contents', async () => {
  const w = createBrowserWorkspace({name}); await w.init();
  try {
    await w.promises.writeFile('/lost','old'); await w.promises.writeFile('/changed','old');
    const info = await activeDatabase(); const external = await opened(database.open(info.name));
    try {
      const tx = external.transaction('contents','readwrite'); const done = completed(tx);
      tx.objectStore('contents').delete('/lost'); tx.objectStore('contents').put(new Uint8Array([1,2,3]),'/changed'); await done;
    } finally { external.close(); }
    await expect(w.promises.readFile('/absent')).rejects.toMatchObject({code:'NOT_FOUND'});
    for (const path of ['/lost','/changed']) await expect(w.promises.readFile(path)).rejects.toMatchObject({code:'CORRUPT_DATA'});
  } finally { await w.dispose(); }
});

test('uses separate names and never reads or alters an unrelated existing database', async () => {
  const old = await opened(database.open(name,7)); old.close();
  const left = createBrowserWorkspace({name}), right = createBrowserWorkspace({name:name+'-other'});
  try {
    await Promise.all([left.init(),right.init()]); await left.promises.writeFile('/only','value');
    await expect(right.promises.readFile('/only')).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(await database.databases()).toContainEqual({name,version:7});
  } finally { await Promise.all([left.dispose(),right.dispose()]); }
});

test('reports unavailable storage and locks explicitly and rejects a blank workspace name', async () => {
  expect(() => createBrowserWorkspace({name:'  '})).toThrow(expect.objectContaining({code:'INVALID_OPTIONS'}));
  vi.stubGlobal('navigator',{});
  await expect(createBrowserWorkspace({name}).init()).rejects.toMatchObject({code:'LOCK_UNAVAILABLE'});
  vi.stubGlobal('indexedDB',undefined);
  await expect(createBrowserWorkspace({name}).init()).rejects.toMatchObject({code:'STORAGE_UNAVAILABLE'});
});

test('a denied Web Lock cannot initialize a database on disk', async () => {
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new DOMException('denied', 'SecurityError')) } });
  await expect(createBrowserWorkspace({name}).init()).rejects.toMatchObject({code:'LOCK_UNAVAILABLE'});
  expect(await database.databases()).toEqual([]);
});

test('a quota failure rolls back already queued metadata and preserves the previous bytes', async () => {
  const workspace = createBrowserWorkspace({name});
  await workspace.init();
  try {
    await workspace.promises.writeFile('/file', 'original');
    const original = IDBObjectStore.prototype.put;
    const fault = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === 'contents') throw new DOMException('fixture', 'QuotaExceededError');
      return original.apply(this, args);
    });
    try { await expect(workspace.promises.writeFile('/file', 'later')).rejects.toMatchObject({code:'QUOTA_EXCEEDED'}); }
    finally { fault.mockRestore(); }
    expect(await workspace.promises.readFile('/file', 'utf8')).toBe('original');
  } finally { await workspace.dispose(); }
});

test('abnormal lock termination aborts the in-flight mutation', async () => {
  const workspace = createBrowserWorkspace({name});
  await workspace.init();
  try {
    await workspace.promises.writeFile('/file', 'original');
    const manager = navigator.locks;
    const fault = vi.spyOn(manager, 'request').mockImplementation((key, options, callback) => {
      const action = typeof options === 'function' ? options : callback;
      if (!action) throw new Error('Expected lock callback');
      const running = action({ name:key, mode:'exclusive' });
      void Promise.resolve(running).catch(() => undefined);
      return Promise.reject(new DOMException('fixture', 'AbortError'));
    });
    try { await expect(workspace.promises.writeFile('/file','later')).rejects.toMatchObject({code:'LOCK_UNAVAILABLE'}); }
    finally { fault.mockRestore(); }
    expect(await workspace.promises.readFile('/file','utf8')).toBe('original');
  } finally { await workspace.dispose(); }
});

test('applies entry and UTF-8 name budgets to an existing directory on every listing', async () => {
  const writer = createBrowserWorkspace({ name });
  await writer.init();
  const exact = createBrowserWorkspace({ name, maxListEntries: 2, maxListNameBytes: 5 });
  const fewerNames = createBrowserWorkspace({ name, maxListEntries: 1, maxListNameBytes: 5 });
  const fewerBytes = createBrowserWorkspace({ name, maxListEntries: 2, maxListNameBytes: 4 });
  try {
    await writer.promises.mkdir('/files');
    await writer.promises.writeFile('/files/a', 'one');
    await writer.promises.writeFile('/files/😀', 'two');
    await Promise.all([exact.init(), fewerNames.init(), fewerBytes.init()]);
    expect(exact.capabilities).toMatchObject({ maxListEntries: 2, maxListNameBytes: 5 });
    expect(await exact.promises.readdir('/files')).toEqual(['a','😀']);
    await expect(fewerNames.promises.readdir('/files')).rejects.toMatchObject({ code: 'METADATA_LIMIT' });
    await expect(fewerBytes.promises.readdir('/files', {withFileTypes:true})).rejects.toMatchObject({ code: 'METADATA_LIMIT' });
    expect(await fewerBytes.promises.readFile('/files/😀', 'utf8')).toBe('two');
    await writer.promises.writeFile('/files/b', 'three');
    await expect(exact.promises.readdir('/files')).rejects.toMatchObject({ code: 'METADATA_LIMIT' });
    await writer.promises.rm('/files/😀');
    expect(await fewerBytes.promises.readdir('/files')).toEqual(['a','b']);
  } finally { await Promise.all([writer.dispose(), exact.dispose(), fewerNames.dispose(), fewerBytes.dispose()]); }
});

test('zero listing budgets allow empty directories and reject nonempty ones', async () => {
  const workspace = createBrowserWorkspace({ name, maxListEntries: 0, maxListNameBytes: 0 });
  await workspace.init();
  try {
    expect(await workspace.promises.readdir('/')).toEqual([]);
    await workspace.promises.mkdir('/directory');
    await expect(workspace.promises.readdir('/')).rejects.toMatchObject({ code: 'METADATA_LIMIT' });
    expect(await workspace.promises.readdir('/directory')).toEqual([]);
  } finally { await workspace.dispose(); }
  expect(() => createBrowserWorkspace({ name, maxListEntries: -1 })).toThrow(expect.objectContaining({code:'INVALID_OPTIONS'}));
  expect(() => createBrowserWorkspace({ name, maxListNameBytes: 0.5 })).toThrow(expect.objectContaining({code:'INVALID_OPTIONS'}));
});
