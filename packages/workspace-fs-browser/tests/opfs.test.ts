import { createHash } from 'node:crypto';
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createOpfsWorkspace } from '../src/opfs.js';
import { verifyWorkspaceFsConformance } from '../../workspace-fs/tests/provider-conformance.js';
import { installOpfsHost } from './opfs-host.js';

let host: ReturnType<typeof installOpfsHost>;
const name = 'archive';
const digest = (bytes: Uint8Array) => ({ byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
beforeEach(() => { host = installOpfsHost(); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(host.locks.size).toBe(0);
});

test('satisfies the same workspace contract and removes the stored blocks', async () => {
  await verifyWorkspaceFsConformance(createOpfsWorkspace({ name }));
  expect(host.bytes.size).toBe(0);
});

test('OPFS is explicit and reports unavailable storage without a fallback', async () => {
  vi.stubGlobal('navigator', {});
  const workspace = createOpfsWorkspace({ name });
  await expect(workspace.init()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  expect(workspace.state).toBe('idle');
  expect(await host.database.databases()).toEqual([]);
});

test('denied permission, invalid options and the ready state remain explicit', async () => {
  const ws = createOpfsWorkspace({ name });
  await expect(ws.createWriter('/file')).rejects.toMatchObject({ code: 'WORKSPACE_NOT_READY' });
  expect(() => createOpfsWorkspace({ name: '' })).toThrow('INVALID_OPTIONS');
  vi.spyOn(host.storage, 'getDirectory').mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
  await expect(ws.init()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
  await ws.init();
  try {
    await expect(ws.createWriter('/')).rejects.toMatchObject({ code: 'IS_DIRECTORY' });
    await expect(ws.createWriter('x/../z')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(ws.createWriter('missing/file')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(ws.fileInfo('/')).rejects.toMatchObject({ code: 'IS_DIRECTORY' });
    await expect(ws.readRange('missing', 1, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await ws.promises.writeFile('/zero', new Uint8Array());
    expect(await ws.fileInfo('zero')).toEqual(digest(new Uint8Array()));
    expect(await ws.readRange('zero', 0, 0)).toEqual(new Uint8Array());
    await expect(ws.readRange('zero', 0, 1)).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(ws.readRange('zero', -1, 0)).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  } finally { await ws.dispose(); }
});

test('keeps a verified checkpoint across close, drops the uncheckpointed tail and publishes once', async () => {
  const w = createOpfsWorkspace({ name });
  const peer = createOpfsWorkspace({ name });
  const block = new Uint8Array(1024 * 1024 + 3).fill(9);
  block.set([1, 2, 3], block.length - 3);
  const expected = digest(block);
  try {
    await Promise.all([w.init(), peer.init()]);
    await w.promises.writeFile('file', 'old');
    const draft = await w.createWriter('file');
    const pending = draft.write(block.subarray(0, -1));
    block.fill(0);
    await pending;
    expect(await draft.checkpoint()).toEqual({ byteLength: block.length - 1 });
    await draft.write(block);
    expect(await peer.promises.readFile('/file', 'utf8')).toBe('old');
    await w.dispose();
    const resumed = await peer.createWriter('/file', { resume: true });
    expect(resumed.byteLength).toBe(block.length - 1);
    await resumed.write(Uint8Array.of(3));
    expect(await resumed.commit(expected)).toEqual(expected);
    await resumed.abort();
    await w.init();
    expect(await w.fileInfo('/file')).toEqual(expected);
    expect(await w.readRange('/file', 1024 * 1024 - 1, 4)).toEqual(Uint8Array.of(9, 1, 2, 3));
    const parts = [];
    for await (const part of w.openRead('/file', { chunkBytes: 512 * 1024 })) parts.push(part.byteLength);
    expect(parts).toEqual([512 * 1024, 512 * 1024, 2, 1]);
    await peer.promises.rm('file');
    expect(host.bytes.size).toBe(0);
  } finally { await Promise.all([w.dispose(), peer.dispose()]); }
});

test('permits sibling writers while conflicting writes and parent removal fail closed', async () => {
  const a = createOpfsWorkspace({ name });
  const b = createOpfsWorkspace({ name });
  try {
    await Promise.all([a.init(), b.init()]);
    await Promise.all([a, b].map(w => w.promises.mkdir('files', { recursive: true })));
    const writer = await a.createWriter('files/a');
    await expect(b.createWriter('/files/a')).rejects.toMatchObject({ code: 'LOCK_UNAVAILABLE' });
    await expect(b.promises.mkdir('files/a')).rejects.toMatchObject({ code: 'LOCK_UNAVAILABLE' });
    await b.promises.mkdir('files', { recursive: true });
    await expect(b.promises.rm('files', { recursive: true })).rejects.toMatchObject({ code: 'LOCK_UNAVAILABLE' });
    await b.promises.writeFile('/files/b', 'ok');
    const pending = writer.write(Uint8Array.of(1));
    await expect(writer.commit()).rejects.toMatchObject({ code: 'WORKSPACE_STALE' });
    await pending;
    await writer.abort();
    await writer.abort();
    expect(await b.promises.readdir('/files')).toEqual(['b']);
    await a.promises.rm('files', { recursive: true });
  } finally { await Promise.all([a.dispose(), b.dispose()]); }
});

test('rejects a mismatched digest and a corrupt checkpoint, discards only a draft on explicit restart', async () => {
  const w = createOpfsWorkspace({ name });
  await w.init();
  try {
    const draft = await w.createWriter('file');
    await draft.write(Uint8Array.of(1));
    await draft.checkpoint();
    await expect(draft.commit(digest(Uint8Array.of(2)))).rejects.toMatchObject({ code: 'CORRUPT_DATA' });
    await draft.abort({ keepPartial: true });
    for (const bytes of host.bytes.values()) bytes.fill(7);
    await expect(w.createWriter('file', { resume: true })).rejects.toMatchObject({ code: 'CORRUPT_DATA' });
    expect(await w.promises.readdir('/')).toEqual([]);
    await (await w.createWriter('file')).abort();
    expect(host.bytes.size).toBe(0);
    await w.promises.writeFile('/file', 'ok');
    for (const bytes of host.bytes.values()) bytes.fill(7);
    await expect(w.readRange('file', 0, 1)).rejects.toMatchObject({ code: 'CORRUPT_DATA' });
    host.bytes.clear();
    await expect(w.promises.readFile('file')).rejects.toMatchObject({ code: 'CORRUPT_DATA' });
  } finally { await w.dispose(); }
});

test('aborts streamed reads and writes and leaves no more active sessions', async () => {
  const w = createOpfsWorkspace({ name });
  await w.init();
  try {
    const controller = new AbortController();
    await w.promises.writeFile('/original', 'old');
    const chunks = w.openRead('/original', { signal: controller.signal, chunkBytes: 1 })[Symbol.asyncIterator]();
    expect((await chunks.next()).value).toEqual(Uint8Array.of(111));
    const draft = await w.createWriter('/original', { signal: controller.signal });
    await draft.write(Uint8Array.of(1, 2));
    host.faults.beforeRead = () => controller.abort();
    await expect(draft.commit()).rejects.toMatchObject({ name: 'AbortError' });
    await expect(chunks.next()).rejects.toMatchObject({ name: 'AbortError' });
    await expect(w.fileInfo('original', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await draft.abort();
    expect(await w.promises.readFile('original', 'utf8')).toBe('old');
    const huge = await w.createWriter('large');
    await expect(huge.write(new Uint8Array(8 * 1024 * 1024 + 1))).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    await huge.abort();
    const stale = w.openRead('original')[Symbol.asyncIterator]();
    await w.dispose();
    await w.init();
    await expect(stale.next()).rejects.toMatchObject({ name: 'AbortError' });
  } finally { await w.dispose(); }
});

test('quota failures in both OPFS and the publication transaction preserve earlier content', async () => {
  const w = createOpfsWorkspace({ name });
  await w.init();
  try {
    await w.promises.writeFile('file', 'old');
    host.faults.write = new DOMException('full', 'QuotaExceededError');
    await expect(w.promises.writeFile('file', 'new')).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    delete host.faults.write;
    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === 'contents' && args[1] === '/file') throw new DOMException('full', 'QuotaExceededError');
      return original.apply(this, args);
    });
    await expect(w.promises.writeFile('file', 'new')).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(await w.promises.readFile('file', 'utf8')).toBe('old');
    expect(host.bytes.size).toBe(1);
  } finally { await w.dispose(); }
});

test('force removal discards hidden partials and retries pending reclamation after reopening', async () => {
  const w = createOpfsWorkspace({ name });
  await w.init();
  try {
    const draft = await w.createWriter('pending');
    await draft.write(Uint8Array.of(7));
    await draft.checkpoint();
    await draft.abort({ keepPartial: true });
    expect(host.bytes.size).toBe(1);
    host.faults.remove = new DOMException('denied', 'NotAllowedError');
    await expect(w.promises.rm('pending', { force: true })).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(host.bytes.size).toBe(1);
    delete host.faults.remove;
    await w.dispose();
    await w.init();
    expect(host.bytes.size).toBe(0);
    const empty = await w.createWriter('pending', { resume: true });
    expect(empty.byteLength).toBe(0);
    await empty.abort();
  } finally { await w.dispose(); }
});
