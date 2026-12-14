import {
  link, mkdir, mkdtemp, realpath, rename, rm, stat, symlink, truncate, utimes, writeFile, type FileHandle,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureFileSnapshot, FileSnapshotError, type FileSnapshotOptions } from '../src/index.js';

// 仅在真实文件操作之间插入确定性变动，记录读请求并核对句柄实际关闭。
type Hook = () => Promise<void> | void;
const observed = vi.hoisted((): {
  handles: FileHandle[];
  reads: number[];
  beforeOpen?: Hook;
  afterRead?: Hook;
  afterClose?: Hook;
} => ({ handles: [], reads: [] }));

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    await observed.beforeOpen?.();
    const handle = await fs.open(...args);
    observed.handles.push(handle);
    return new Proxy(handle, { get(target, property) {
      if (property === 'read') return async (bytes: Uint8Array, offset: number, length: number, position: number) => {
        observed.reads.push(length);
        const result = await target.read(bytes, offset, length, position);
        const hook = observed.afterRead;
        delete observed.afterRead;
        await hook?.();
        return result;
      };
      if (property === 'close') return async () => {
        await target.close();
        await observed.afterClose?.();
      };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
});

const temporary = resolve(import.meta.dirname, '../../../tmp');
const raw = Uint8Array.of(0, 255, 13, 10);
let root: string;
let file: string;
const options = (): FileSnapshotOptions => ({
  rootDirectory: root, path: 'd/a', maxBytes: raw.byteLength, hardLinks: 'reject',
});

beforeEach(async () => {
  await mkdir(temporary, { recursive: true });
  root = await mkdtemp(join(temporary, 'fsn-'));
  await mkdir(join(root, 'd'));
  file = join(root, 'd', 'a');
  await writeFile(file, raw);
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete observed.beforeOpen;
  delete observed.afterRead;
  delete observed.afterClose;
  observed.reads.length = 0;
  const handles = observed.handles.splice(0);
  try {
    for (const handle of handles) expect(handle.fd).toBe(-1);
  } finally {
    for (const handle of handles) if (handle.fd >= 0) await handle.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('allocates exactly the observed size, probes one byte, and rechecks without reopening', async () => {
  const input = { ...options(), maxBytes: Number.MAX_SAFE_INTEGER, expectedByteLength: raw.length };
  const operation = captureFileSnapshot(input);
  input.path = '../outside';
  input.maxBytes = 0;
  const snapshot = await operation;
  expect(snapshot.bytes).toEqual(raw);
  expect(snapshot.bytes.buffer.byteLength).toBe(raw.byteLength);
  expect(snapshot.canonicalPath).toBe(await realpath(file));
  expect(observed.reads).toEqual([raw.byteLength, 1]);
  await snapshot.verify();
  expect(observed.handles).toHaveLength(1);
  await rename(file, join(root, 'old'));
  await writeFile(file, raw);
  await expect(snapshot.verify()).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
  expect(snapshot.bytes).toEqual(raw);
});

it('allows empty files at a zero-byte limit', async () => {
  await truncate(file, 0);
  const result = await captureFileSnapshot({ ...options(), maxBytes: 0, expectedByteLength: 0 });
  expect(result.bytes).toHaveLength(0);
  expect(observed.reads).toEqual([1]);
});

it.each([
  { maxBytes: -1 }, { maxBytes: Infinity }, { maxBytes: 1.5 }, { expectedByteLength: -1 },
  { expectedByteLength: Number.MAX_SAFE_INTEGER + 1 }, { hardLinks: undefined }, { hardLinks: 'unknown' },
  { signal: {} }, { deadlineMilliseconds: Number.NaN }, { deadlineMilliseconds: Infinity },
])('rejects invalid options before open %o', async invalid => {
  const input = Object.assign(options(), invalid);
  await expect(captureFileSnapshot(input)).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  expect(observed.handles).toHaveLength(0);
});

it('checks declared length before the actual byte budget, both before open', async () => {
  await expect(captureFileSnapshot({ ...options(), maxBytes: 1, expectedByteLength: 1 }))
    .rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
  await expect(captureFileSnapshot({ ...options(), maxBytes: 1 })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
  expect(observed.handles).toHaveLength(0);
});

it.each(['', '/d/a', '../a', 'd\\a', 'd//a', 'd/./a', 'd', 'missing', 'd/a/subpath'])(
  'rejects unsafe or non-file input %j without exposing filesystem errors', async path => {
    const operation = captureFileSnapshot({ ...options(), path });
    await expect(operation).rejects.toBeInstanceOf(FileSnapshotError);
    await expect(operation).rejects.toMatchObject({ code: 'INVALID_SOURCE', message: 'INVALID_SOURCE' });
    await expect(operation).rejects.not.toHaveProperty('cause');
    expect(observed.handles).toHaveLength(0);
  },
);

it('requires an absolute directory and rejects linked roots, ancestors and leaf files', async () => {
  const alias = join(root, 'alias');
  await symlink(join(root, 'd'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  await symlink(file, join(root, 'link'), 'file');
  for (const overrides of [
    { rootDirectory: 'relative' }, { rootDirectory: file }, { rootDirectory: alias, path: 'a' },
    { path: 'alias/a' }, { path: 'link' },
  ]) {
    await expect(captureFileSnapshot({ ...options(), ...overrides })).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
  }
  expect(observed.handles).toHaveLength(0);
});

it('applies the explicit hard-link policy and rechecks link counts even when allowed', async () => {
  const alias = join(root, 'alias');
  await link(file, alias);
  await expect(captureFileSnapshot(options())).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
  expect(observed.handles).toHaveLength(0);
  const result = await captureFileSnapshot({ ...options(), hardLinks: 'allow' });
  expect(result.bytes).toEqual(raw);
  await rm(alias);
  await expect(result.verify()).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
});

it('checks opened identity before reading any bytes', async () => {
  observed.beforeOpen = async () => {
    await rename(file, join(root, 'old'));
    await writeFile(file, raw);
  };
  await expect(captureFileSnapshot(options())).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
  expect(observed.handles).toHaveLength(1);
  expect(observed.reads).toEqual([]);
});

it.each(['replace', 'grow', 'shrink', 'timestamp', 'hardlink'])('rejects %s during a real read', async change => {
  const size = 65_537;
  await writeFile(file, new Uint8Array(size));
  observed.afterRead = async () => {
    if (change === 'replace') {
      await rename(file, join(root, 'old'));
      await writeFile(file, new Uint8Array(size));
    } else if (change === 'timestamp') {
      const before = await stat(file);
      await utimes(file, before.atime, new Date(before.mtimeMs - 120_000));
    } else if (change === 'hardlink') await link(file, join(root, 'alias'));
    else await truncate(file, change === 'grow' ? size + 8 : 1);
  };
  await expect(captureFileSnapshot({ ...options(), maxBytes: size })).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
  expect(observed.handles).toHaveLength(1);
  expect(observed.reads[0]).toBe(65_536);
  expect(observed.reads.reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(size + 1);
});

it('rechecks path identity after the handle closes', async () => {
  observed.afterClose = () => truncate(file, 1);
  await expect(captureFileSnapshot(options())).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' });
});

it.each(['before', 'reading', 'closing', 'verifying'])('honors cancellation when %s', async stage => {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('private reason'));
  if (stage === 'before') abort();
  if (stage === 'reading') observed.afterRead = abort;
  if (stage === 'closing') observed.afterClose = abort;
  const operation = captureFileSnapshot({ ...options(), signal: controller.signal });
  if (stage === 'verifying') {
    const snapshot = await operation;
    abort();
    await expect(snapshot.verify()).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
  } else {
    await expect(operation).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
    await expect(operation).rejects.not.toHaveProperty('cause');
  }
  expect(observed.handles).toHaveLength(stage === 'before' ? 0 : 1);
  if (stage === 'reading') expect(observed.reads).toEqual([raw.byteLength]);
});

it.each(['opening', 'reading', 'verifying'])('shares the original monotonic deadline when %s', async stage => {
  const deadlineMilliseconds = 10_321.5;
  let now = stage === 'opening' ? deadlineMilliseconds : 10_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  if (stage === 'reading') observed.afterRead = () => { now = deadlineMilliseconds; };
  const operation = captureFileSnapshot({ ...options(), deadlineMilliseconds });
  if (stage === 'verifying') {
    const snapshot = await operation;
    now = deadlineMilliseconds;
    await expect(snapshot.verify()).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
  } else {
    await expect(operation).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
  }
  expect(observed.handles).toHaveLength(stage === 'opening' ? 0 : 1);
  if (stage === 'reading') expect(observed.reads).toEqual([raw.byteLength]);
});

it.each([false, true])('reports unconfirmed closure independently of read failure (%s)', async failRead => {
  if (failRead) observed.afterRead = () => { throw new Error('private read failure'); };
  observed.afterClose = () => { throw new Error('private close failure'); };
  const operation = captureFileSnapshot(options());
  await expect(operation).rejects.toMatchObject({
    code: 'CLOSURE_UNCONFIRMED', operationFailure: failRead ? 'INVALID_SOURCE' : undefined,
  });
  await expect(operation).rejects.not.toHaveProperty('cause');
  expect(observed.handles).toHaveLength(1);
});
