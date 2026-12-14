import { expect, test, vi } from 'vitest';
import { createHttpRangeArtifactSource, type HttpRangeRequest } from '../src/http.js';
import { createArtifactTransferSession, transferArtifactStream } from '../src/index.js';

const limits = { maxFiles: 3, maxConcurrentFiles: 1, maxFileBytes: 16, maxTotalBytes: 16,
  maxChunkBytes: 2, timeoutMilliseconds: 3000, closeTimeoutMilliseconds: 1000 };
const plan = { byteLength: 6, segmentBytes: 2, maxConcurrentRequests: 2, maxBufferedBytes: 4 };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function response(index: number, body: BodyInit | null, headers: Record<string, string> = {}) {
  return new Response(body, { status: 206, headers: { 'Content-Range': `bytes ${index * 2}-${index * 2 + 1}/6`, ...headers } });
}

test('rejects inconsistent plans or digests before requesting any bytes', () => {
  const request = vi.fn(async () => response(0, 'ab'));
  for (const changes of [
    { byteLength: -1 }, { byteLength: 3.5 }, { byteLength: Number.MAX_SAFE_INTEGER + 1 },
    { segmentBytes: 0 }, { maxConcurrentRequests: 0 }, { maxConcurrentRequests: 2.5 },
    { maxBufferedBytes: 1 }, { maxBufferedBytes: Infinity }, { segmentSha256: [] },
    { segmentSha256: ['bad', 'bad', 'bad'] }, { segmentSha256: Array<string>(3) },
  ]) {
    expect(() => createHttpRangeArtifactSource({ ...plan, request, ...changes }))
      .toThrowError(expect.objectContaining({ code: 'INVALID_OPTIONS' }));
  }
  expect(request).not.toHaveBeenCalled();
});

test('empty, aborted and invalid reads never start a request', async () => {
  const request = vi.fn(async () => response(0, 'ab'));
  const empty = createHttpRangeArtifactSource({ ...plan, request, byteLength: 0, segmentSha256: [] });
  await expect(empty.open(new AbortController().signal)[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true });
  const source = createHttpRangeArtifactSource({ ...plan, request });
  await expect(source.open(AbortSignal.abort())[Symbol.asyncIterator]().next())
    .rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
  await expect(source.open(new AbortController().signal, { maxChunkBytes: 0 })[Symbol.asyncIterator]().next())
    .rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  expect(request).not.toHaveBeenCalled();
});

test('accepts a final fragment smaller than the configured segment and snapshots the expected hash', async () => {
  const expected = ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'];
  const source = createHttpRangeArtifactSource({ ...plan, byteLength: 3, segmentBytes: 4, maxBufferedBytes: 3,
    segmentSha256: expected, async request() {
      return new Response('abc', { status: 206, headers: { 'Content-Range': 'Bytes 0-2/3', 'Content-Encoding': 'identity' } });
    } });
  expected[0] = '0'.repeat(64);
  const reader = source.open(new AbortController().signal)[Symbol.asyncIterator]();
  await expect(reader.next()).resolves.toMatchObject({ value: Uint8Array.of(97, 98, 99) });
  await expect(reader.next()).resolves.toMatchObject({ done: true });
});

test('rejects missing bodies, encoded data and chunks with forged byte boundaries', async () => {
  const forged = Uint8Array.of(1, 2, 3);
  Object.defineProperty(forged, 'byteLength', { value: 2 });
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(forged); controller.close(); } });
  for (const invalid of [response(0, null), response(0, 'ab', { 'Content-Encoding': 'gzip' }), response(0, stream)]) {
    const source = createHttpRangeArtifactSource({ ...plan, maxConcurrentRequests: 1, async request() { return invalid; } });
    await expect(source.open(new AbortController().signal)[Symbol.asyncIterator]().next())
      .rejects.toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'complete' });
    expect(invalid.body?.locked).not.toBe(true);
  }
});

test.each([
  { maxConcurrentRequests: 2, maxBufferedBytes: 6 },
  { maxConcurrentRequests: 3, maxBufferedBytes: 5 },
])('holds both active and ready segments in the bounded window until consumed (%o)', async bounds => {
  const first = deferred(), second = deferred(), pendingWrite = deferred(), proceed = deferred();
  const requests: string[] = [], written: string[] = [];
  const source = createHttpRangeArtifactSource({ ...plan, ...bounds, async request({ range, index }) {
    requests.push(range);
    if (index === 0) await first.promise;
    if (index === 1) second.resolve();
    return response(index, 'abcdef'.slice(index * 2, index * 2 + 2));
  } });
  const transfer = transferArtifactStream({ session: createArtifactTransferSession(limits), source, sink: {
    async write(bytes) {
      written.push(Buffer.from(bytes).toString());
      if (written.length === 1) { pendingWrite.resolve(); await proceed.promise; }
    },
    async commit() {}, async abort() {},
  } });
  try {
    await second.promise;
    expect(requests).toEqual(['bytes=0-1', 'bytes=2-3']);
    expect(written).toEqual([]);
    first.resolve();
    await pendingWrite.promise;
    expect(requests).toEqual(['bytes=0-1', 'bytes=2-3']);
    expect(written).toEqual(['ab']);
  } finally {
    first.resolve();
    proceed.resolve();
    await transfer;
  }
  expect(written).toEqual(['ab', 'cd', 'ef']);
  expect(requests).toEqual(['bytes=0-1', 'bytes=2-3', 'bytes=4-5']);
});

test('a later rejection aborts the first request, waits for its late body and never leaks transport errors', async () => {
  const aborted = deferred(), settle = deferred(), cancel = vi.fn();
  const request = vi.fn(async ({ index, signal }: HttpRangeRequest) => {
    if (index === 1) throw Error('private url');
    signal.addEventListener('abort', aborted.resolve, { once: true });
    await settle.promise;
    return response(index, new ReadableStream<Uint8Array>({ cancel }));
  });
  const source = createHttpRangeArtifactSource({ ...plan, request });
  const next = source.open(new AbortController().signal)[Symbol.asyncIterator]().next();
  const failed = vi.fn();
  const observed = next.catch((error: unknown) => { failed(); return error; });
  try {
    await aborted.promise;
    expect(failed).not.toHaveBeenCalled();
  } finally { settle.resolve(); }
  const error = await observed;
  expect(error).toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'complete' });
  expect(JSON.stringify(error)).not.toContain('private');
  expect(request).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledOnce();
});

test('returning early cancels an active reader and releases its lock', async () => {
  const cancel = vi.fn(), body = new ReadableStream<Uint8Array>({ cancel });
  const source = createHttpRangeArtifactSource({ ...plan,
    async request({ index }) { return response(index, index === 0 ? 'ab' : body); } });
  const reader = source.open(new AbortController().signal)[Symbol.asyncIterator]();
  await expect(reader.next()).resolves.toMatchObject({ value: Uint8Array.of(97, 98) });
  expect(body.locked).toBe(true);
  await reader.return?.();
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test('invalid headers trigger cancellation and a failed cancellation quarantines the transfer slot', async () => {
  const session = createArtifactTransferSession(limits);
  const cancel = vi.fn(async () => { throw Error('private close error'); });
  const body = new ReadableStream<Uint8Array>({ cancel });
  const source = createHttpRangeArtifactSource({ ...plan, maxConcurrentRequests: 1,
    async request() { return response(0, body, { 'Content-Length': '3' }); } });
  const sink = () => ({ async write() {}, async commit() {}, async abort() {} });
  await expect(transferArtifactStream({ session, source, sink: sink() }))
    .rejects.toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'failed' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  await expect(transferArtifactStream({ session, source, sink: sink() }))
    .rejects.toMatchObject({ code: 'CONCURRENCY_LIMIT' });
});
