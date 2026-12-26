import { expect, test, vi } from 'vitest';
import { assertHttpRangeResponse, createHttpRangeArtifactSource, planHttpRange } from '../src/http.js';

const options = { byteLength: 10, startOffset: 3, segmentBytes: 4 };
const bounds = { maxConcurrentRequests: 1, maxBufferedBytes: 4 };
const interval = { start: 3, end: 6, length: 4, totalBytes: 10, range: 'bytes=3-6' };
const headers = { 'Content-Range': 'bytes 3-6/10', 'Content-Length': '4', ETag: '"v1"' };
const invalid = expect.objectContaining({ code: 'INVALID_OPTIONS' });
const failed = expect.objectContaining({ code: 'SOURCE_FAILED' });

test('plans inclusive absolute ranges from zero, a saved offset, and the last safe bytes', () => {
  expect(planHttpRange({ byteLength: 10, segmentBytes: 4 }))
    .toEqual({ start: 0, end: 3, length: 4, totalBytes: 10, range: 'bytes=0-3' });
  expect(planHttpRange(options)).toEqual(interval);
  expect(planHttpRange({ ...options, startOffset: 7 }))
    .toEqual({ start: 7, end: 9, length: 3, totalBytes: 10, range: 'bytes=7-9' });
  const total = Number.MAX_SAFE_INTEGER;
  expect(planHttpRange({ byteLength: total, startOffset: total - 2, segmentBytes: total }))
    .toEqual({ start: total - 2, end: total - 1, length: 2, totalBytes: total, range: 'bytes=9007199254740989-9007199254740990' });
});

test('rejects invalid bounds before starting any request', () => {
  const request = vi.fn(async () => new Response());
  for (const changes of [
    { startOffset: -1 }, { startOffset: 3.5 }, { startOffset: 11 }, { startOffset: Number.NaN },
    { byteLength: Number.MAX_SAFE_INTEGER + 1 }, { segmentBytes: 0 }, { segmentBytes: Infinity },
  ]) {
    expect(() => planHttpRange({ ...options, ...changes })).toThrowError(invalid);
    expect(() => createHttpRangeArtifactSource({ ...options, ...changes, ...bounds, request })).toThrowError(invalid);
  }
  expect(() => createHttpRangeArtifactSource({ ...options, ...bounds, request, segmentSha256: Array<string>(3).fill('0'.repeat(64)) }))
    .toThrowError(invalid);
  expect(request).not.toHaveBeenCalled();
});

test('at EOF there is no next range, buffer reservation, digest or request', async () => {
  const request = vi.fn(async () => new Response());
  const eof = { ...options, startOffset: 10 };
  expect(planHttpRange(eof)).toBeUndefined();
  const source = createHttpRangeArtifactSource({ ...eof, ...bounds, maxBufferedBytes: 1, segmentSha256: [], request });
  await expect(source.open(new AbortController().signal)[Symbol.asyncIterator]().next()).resolves.toMatchObject({ done: true });
  expect(request).not.toHaveBeenCalled();
});

test('validates metadata alone, without consuming or closing any body', () => {
  const values = new Headers({ ...headers, 'Content-Encoding': 'Identity' });
  const metadata = { status: 206, headers: { get: (name: string) => values.get(name) } };
  expect(() => assertHttpRangeResponse(interval, metadata, '"v1"')).not.toThrow();
  values.delete('Content-Length');
  values.delete('ETag');
  expect(() => assertHttpRangeResponse(interval, metadata)).not.toThrow();
  expect(() => assertHttpRangeResponse(interval, metadata, '"v1"')).toThrowError(failed);
  values.delete('Content-Range');
  expect(() => assertHttpRangeResponse(interval, metadata)).toThrowError(failed);
});

test('rejects inconsistent plans and isolates metadata reader failures', () => {
  const get = vi.fn(() => { throw Error('private transport error'); });
  const metadata = { status: 206, headers: { get } };
  for (const changes of [{ end: 7 }, { totalBytes: 6 }, { length: 3 }, { range: 'bytes=0-3' }]) {
    expect(() => assertHttpRangeResponse({ ...interval, ...changes }, metadata)).toThrowError(invalid);
  }
  expect(get).not.toHaveBeenCalled();
  expect(() => assertHttpRangeResponse(interval, metadata)).toThrowError(failed);
  expect(get).toHaveBeenCalledOnce();
});

test.each([
  [200, {}], [416, {}],
  [206, { 'Content-Range': 'bytes 0-3/7' }], [206, { 'Content-Range': 'bytes 3-6/7' }],
  [206, { 'Content-Range': 'bytes 4-7/10' }], [206, { 'Content-Range': 'bytes 3-7/10' }],
  [206, { 'Content-Length': '3' }], [206, { 'Content-Length': '4.0' }], [206, { 'Content-Encoding': 'gzip' }],
  [206, { ETag: 'W/"v1"' }], [206, { ETag: '"V1"' }], [206, { ETag: '"v1", "v1"' }],
] as const)('rejects a response with status %i and mismatched metadata %o', (status, changes) => {
  const metadata = { status, headers: new Headers({ ...headers, ...changes }) };
  expect(() => assertHttpRangeResponse(interval, metadata, '"v1"')).toThrowError(failed);
});

test('rejects weak or malformed expected validators before reading', () => {
  const request = vi.fn(async () => new Response());
  for (const expectedETag of ['W/"v1"', 'v1', '"v 1"', '"v"1"', '"v1"\n', '"v1", "v2"', '*']) {
    expect(() => assertHttpRangeResponse(interval, { status: 206, headers: new Headers(headers) }, expectedETag))
      .toThrowError(invalid);
    expect(() => createHttpRangeArtifactSource({ ...options, ...bounds, request, expectedETag })).toThrowError(invalid);
  }
  expect(request).not.toHaveBeenCalled();
});

test('the source cancels a version mismatch before delivery even when the bytes match', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(Uint8Array.of(3, 4, 5, 6)); controller.close(); }, cancel,
  }, { highWaterMark: 0 });
  const request = vi.fn(async () => new Response(body, { status: 206, headers }));
  const source = createHttpRangeArtifactSource({ ...options, ...bounds, expectedETag: '"v2"', request });
  await expect(source.open(new AbortController().signal)[Symbol.asyncIterator]().next())
    .rejects.toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'complete' });
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ range: 'bytes=3-6' }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

test.each(['hi', 'hijk'])('does not deliver an incomplete or oversized last segment "%s"', async body => {
  const request = vi.fn(async () => new Response(body, { status: 206, headers: { 'Content-Range': 'bytes 7-9/10' } }));
  const source = createHttpRangeArtifactSource({ ...options, ...bounds, request, startOffset: 7, maxBufferedBytes: 3 });
  await expect(source.open(new AbortController().signal, { maxChunkBytes: 1 })[Symbol.asyncIterator]().next())
    .rejects.toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'complete' });
  expect(request).toHaveBeenCalledOnce();
});
