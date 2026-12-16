import { WorkspaceBase, WorkspaceError, normalizeWorkspacePath, type WorkspaceBackend } from '@openge/forge-workspace-fs';
import { openWorkspaceDatabase } from '../database.js';
import { workspaceFiles } from '../files.js';
import { type BrowserWorkspaceOptions, workspaceSettings } from '../provider.js';
import { Blocks, checkAbort, openRoot, opfsError } from './blocks.js';
import { Catalog, maxParts, partBytes } from './catalog.js';
import { lockPath } from './locks.js';
import { readBytes, readChunks } from './reader.js';
import { Writer } from './writer.js';
import type { OpfsReadOptions, OpfsWorkspace, OpfsWriterOptions } from './contracts.js';

async function open(name: string, limits: ReturnType<typeof workspaceSettings>['limits']) {
  const { namespace, directory } = await openRoot(name);
  const db = await openWorkspaceDatabase(name, 'opfs');
  const files = workspaceFiles(db, limits);
  const catalog = new Catalog(db);
  const blocks = new Blocks(directory, catalog);
  const lifetime = new AbortController();
  const writers = new Set<Writer>();
  const active = new Set<Promise<unknown>>();
  try { await blocks.collect(); }
  catch (error) { db.close(); throw error; }

  const check = (signal?: AbortSignal) => checkAbort(lifetime.signal, signal);
  function track<T>(start: () => Promise<T>): Promise<T> {
    const pending = Promise.resolve().then(() => { check(); return start(); })
      .catch(error => { throw opfsError(error); })
      .finally(() => { active.delete(pending); });
    active.add(pending);
    return pending;
  }

  async function create(path: string, { resume = false, signal }: OpfsWriterOptions = {}) {
    check(signal);
    if (path === '/') throw new WorkspaceError('IS_DIRECTORY');
    if (typeof resume !== 'boolean') throw new WorkspaceError('INVALID_OPTIONS');
    const lease = await lockPath(namespace, path);
    const guard = () => { check(signal); lease.check(); };
    try {
      guard();
      const pending = await catalog.begin(path, resume);
      if (resume) {
        await blocks.trim(pending.id, pending.parts.length);
        await blocks.verify(pending, guard);
      } else await blocks.collect();
      guard();
      const writer = new Writer(path, pending, catalog, blocks, lease, lifetime.signal, signal, () => writers.delete(writer));
      writers.add(writer);
      return writer;
    } catch (error) {
      await lease.release();
      throw opfsError(error);
    }
  }

  async function read(path: string, options: OpfsReadOptions) {
    const guard = () => check(options.signal);
    guard();
    try { return await readBytes(blocks, await catalog.committed(path), options, guard); }
    catch (error) { throw opfsError(error); }
  }

  const backend: WorkspaceBackend = {
    ...files,
    async mkdir(path, recursive) {
      const lease = await lockPath(namespace, path, 'shared');
      try {
        lease.check();
        await files.mkdir(path, recursive);
      } finally { await lease.release(); }
    },
    read: path => read(path, {}),
    async write(path, bytes) {
      const writer = await create(path);
      try {
        for (let offset = 0; offset < bytes.byteLength; offset += partBytes) {
          await writer.write(bytes.subarray(offset, offset + partBytes));
        }
        await writer.commit();
      } finally { await writer.abort(); }
    },
    async remove(path, recursive, force) {
      const lease = await lockPath(namespace, path);
      try {
        lease.check();
        await catalog.remove(path, recursive, force);
        await blocks.collect();
      } finally { await lease.release(); }
    },
    async close() {
      lifetime.abort();
      await Promise.allSettled(active);
      const results = await Promise.allSettled([...writers].map(writer => writer.abort({ keepPartial: true })));
      db.close();
      if (results.some(result => result.status === 'rejected')) throw new WorkspaceError('WORKSPACE_CLEANUP_FAILED');
    },
  };
  return {
    backend,
    createWriter: (path: string, options?: OpfsWriterOptions) => track(() => create(normalizeWorkspacePath(path), options)),
    fileInfo: (path: string, signal?: AbortSignal) => track(async () => {
      check(signal);
      const { byteLength, sha256 } = await catalog.committed(normalizeWorkspacePath(path));
      check(signal);
      return { byteLength, sha256 };
    }),
    readRange: (path: string, offset: number, length: number, signal?: AbortSignal) =>
      track(() => read(normalizeWorkspacePath(path), { offset, length, ...(signal ? { signal } : {}) })),
    async *openRead(path: string, options: OpfsReadOptions) {
      const guard = () => check(options.signal);
      guard();
      const file = await track(() => catalog.committed(normalizeWorkspacePath(path)));
      const chunks = readChunks(blocks, file, options, guard);
      for (;;) {
        const chunk = await track(() => chunks.next());
        if (chunk.done) return;
        yield chunk.value;
      }
    },
  };
}

export function createOpfsWorkspace(options: BrowserWorkspaceOptions): OpfsWorkspace {
  const { name, limits } = workspaceSettings(options);
  let session: Awaited<ReturnType<typeof open>> | undefined;
  const workspace = new WorkspaceBase({
    synchronous: false, label: 'opfs', persistence: 'persistent', maxFileBytes: partBytes * maxParts, quotaBytes: null, ...limits,
  }, async () => {
    session = await open(name, limits);
    return session.backend;
  });
  function ready() {
    if (workspace.state === 'disposing') throw new WorkspaceError('WORKSPACE_DISPOSING');
    if (workspace.state === 'cleanup-failed') throw new WorkspaceError('WORKSPACE_CLEANUP_FAILED');
    if (!session || workspace.state !== 'ready') throw new WorkspaceError('WORKSPACE_NOT_READY');
    return session;
  }
  return Object.assign(workspace, {
    async createWriter(path: string, settings?: OpfsWriterOptions) { return ready().createWriter(path, { ...settings }); },
    async fileInfo(path: string, signal?: AbortSignal) { return ready().fileInfo(path, signal); },
    async readRange(path: string, offset: number, length: number, signal?: AbortSignal) {
      return ready().readRange(path, offset, length, signal);
    },
    openRead(path: string, settings?: OpfsReadOptions) { return ready().openRead(path, { ...settings }); },
  });
}
