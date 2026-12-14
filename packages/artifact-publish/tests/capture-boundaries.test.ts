import { link, mkdir, mkdtemp, rm, stat, utimes, writeFile, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureArtifactFiles, publishArtifactFiles } from '../src/node.js';
import type { ArtifactFileCaptureOptions } from '../src/node.js';
import { MemoryTransport, options as publicationOptions, plan } from './memory-transport.js';

const tracked = vi.hoisted((): {
  handles: FileHandle[]; afterRead: (() => Promise<void>) | undefined; failClose: boolean; reads: number;
} => ({ handles: [], afterRead: undefined, failClose: false, reads: 0 }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args); tracked.handles.push(handle);
    return new Proxy(handle, { get(target, key) {
      if (key === 'read') return async (...readArgs: unknown[]) => {
        tracked.reads++;
        const result = await Reflect.apply(target.read, target, readArgs);
        const hook = tracked.afterRead; tracked.afterRead = undefined; await hook?.();
        return result;
      };
      if (key === 'close') return async () => {
        await target.close();
        if (tracked.failClose) throw new Error('private close diagnostic');
      };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
});

let root: string;
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const options = (): ArtifactFileCaptureOptions => ({
  sources: [{ rootDirectory: root, closure: 'exact', files: [{ path: 'payload', sourcePath: 'a', role: 'control' }] }],
  pathCaseSensitivity: 'case-sensitive', maxFiles: 10, maxEntries: 100,
  maxFileBytes: 1024, maxTotalBytes: 4096, maxManifestBytes: 2048, timeoutMilliseconds: 5000,
});
beforeEach(async () => {
  await mkdir(resolve(repositoryRoot, 'tmp'), { recursive: true });
  root = await mkdtemp(resolve(repositoryRoot, 'tmp', 'capb-'));
  await writeFile(resolve(root, 'a'), 'abc');
});
afterEach(async () => {
  vi.restoreAllMocks();
  tracked.afterRead = undefined; tracked.failClose = false; tracked.reads = 0;
  for (const handle of tracked.handles) if (handle.fd >= 0) await handle.close();
  tracked.handles.length = 0;
  await rm(root, { recursive: true, force: true });
});

it('applies the native filename rules without accepting Windows aliases', async () => {
  const sourcePath = 'a.';
  const source = { rootDirectory: root, closure: 'declared' as const, files: [{ path: 'payload', sourcePath, role: 'control' as const }] };
  if (process.platform !== 'win32') await writeFile(resolve(root, sourcePath), 'posix');
  const operation = captureArtifactFiles({ ...options(), sources: [source] });
  if (process.platform === 'win32') {
    await expect(operation).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
    expect(tracked.handles).toHaveLength(0);
  } else {
    expect(new TextDecoder().decode((await operation).readFile('payload'))).toBe('posix');
  }
});

it('continues accepting regular files with multiple hard links', async () => {
  await link(resolve(root, 'a'), resolve(root, 'alias'));
  const input = options();
  const result = await captureArtifactFiles({ ...input, sources: input.sources.map(source => ({ ...source, closure: 'declared' })) });
  expect(new TextDecoder().decode(result.readFile('payload'))).toBe('abc');
});

it('uses the original deadline during reads and confirms file closure', async () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  tracked.afterRead = async () => { now = 10_000; };
  await expect(captureArtifactFiles(options())).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
  expect(tracked.handles).toHaveLength(1);
  expect(tracked.reads).toBe(1);
  expect(tracked.handles[0]?.fd).toBe(-1);
});

it.each(['rewrite', 'grow', 'replace'])('rejects a real file %s during capture and closes handles', async kind => {
  const path = resolve(root, 'a');
  tracked.afterRead = async () => {
    const before = kind === 'rewrite' ? await stat(path) : undefined;
    if (kind === 'replace') await rm(path);
    await writeFile(path, kind === 'grow' ? 'longer' : 'def');
    // A same-size write can retain both timestamps within a filesystem clock tick.
    if (before) await utimes(path, before.atime, new Date(before.mtimeMs - 120_000));
  };
  await expect(captureArtifactFiles(options())).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
  for (const handle of tracked.handles) await expect(handle.stat()).rejects.toMatchObject({ code: 'EBADF' });
});

it('rejects a file added after the first closure scan', async () => {
  tracked.afterRead = () => writeFile(resolve(root, 'new'), 'new');
  await expect(captureArtifactFiles(options())).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
});

it('rechecks previously empty subtrees after reading payload bytes', async () => {
  await mkdir(resolve(root, 'empty', 'nested'), { recursive: true });
  tracked.afterRead = () => writeFile(resolve(root, 'empty', 'nested', 'later'), 'new');
  await expect(captureArtifactFiles(options())).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
  for (const handle of tracked.handles) await expect(handle.stat()).rejects.toMatchObject({ code: 'EBADF' });
});

it('rejects cancellation after a real read and closes handles', async () => {
  const controller = new AbortController();
  tracked.afterRead = async () => { controller.abort(); };
  await expect(captureArtifactFiles({ ...options(), signal: controller.signal })).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
  for (const handle of tracked.handles) await expect(handle.stat()).rejects.toMatchObject({ code: 'EBADF' });
});

it('fails closed with structured diagnostics when file closure is not confirmed', async () => {
  tracked.failClose = true;
  const operation = captureArtifactFiles(options());
  await expect(operation).rejects.toMatchObject({ code: 'CLOSURE_UNCONFIRMED' });
  await expect(operation).rejects.not.toHaveProperty('cause');
});

it('counts an unconfirmed file separately from the closed transport and preserves the failed key', async () => {
  const transport = new MemoryTransport();
  const input = plan();
  const descriptor = input.objects[0];
  await writeFile(resolve(root, 'a'), descriptor.bytes);
  tracked.failClose = true;
  await expect(publishArtifactFiles(transport, root, {
    ...input, objects: [{ ...descriptor, path: 'a' }],
  }, { ...publicationOptions, pathCaseSensitivity: 'case-sensitive' })).rejects.toMatchObject({
    code: 'CLOSURE_UNCONFIRMED', key: descriptor.key, closure: { status: 'unconfirmed', activeRequests: 1 },
  });
  expect(transport.events).toEqual(['close']);
});

it('snapshots caller source mappings and response policy before asynchronous work', async () => {
  const headers = { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-cache' };
  const files = [{ path: 'payload', sourcePath: 'a', role: 'asset' as const, responseHeaders: headers }];
  const operation = captureArtifactFiles({ ...options(), sources: [{ rootDirectory: root, closure: 'exact', files }] });
  const first = files[0]; if (!first) throw new Error('missing fixture');
  first.sourcePath = 'missing'; headers['Cache-Control'] = 'modified';
  const result = await operation;
  expect(new TextDecoder().decode(result.readFile('payload'))).toBe('abc');
  expect(result.manifest.files[0]).toMatchObject({ responseHeaders: { 'cache-control': 'no-cache' } });
});
