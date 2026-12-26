import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { expect, test, vi } from 'vitest';
import { createArtifactTransferSession, transferArtifactStream, verifyArtifactStream, type ArtifactTransferLimits } from '../src/index.js';
import { createHttpRangeArtifactSource, type HttpRangeRequest } from '../src/http.js';

function session(overrides: Partial<ArtifactTransferLimits> = {}) {
  return createArtifactTransferSession({ maxFiles: 2, maxConcurrentFiles: 1, maxFileBytes: 16, maxTotalBytes: 16,
    maxChunkBytes: 2, timeoutMilliseconds: 3000, closeTimeoutMilliseconds: 1000, ...overrides });
}
function target() {
  const writes: string[] = [];
  return { writes, async write(bytes: Uint8Array) { writes.push(Buffer.from(bytes).toString()); },
    commit: vi.fn(async () => {}), abort: vi.fn(async () => {}) };
}
function digest(content: string) { return createHash('sha256').update(content).digest('hex'); }
const single = { byteLength: 3, segmentBytes: 3, maxConcurrentRequests: 1, maxBufferedBytes: 3 };
const abc = { byteLength: 3, sha256: digest('abc') };
async function withServer(handle: RequestListener, run: (request: (input: HttpRangeRequest) => Promise<Response>) => Promise<void>) {
  const server = createServer((request, response) => {
    // 拒绝分片会取消本次请求。相邻的独立传输不能复用正在被取消的连接。
    response.setHeader('Connection', 'close');
    handle(request, response);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('HTTP_ADDRESS_REQUIRED');
    const url = `http://127.0.0.1:${address.port}/file`;
    await run(({ range, signal }) => fetch(url, { headers: { Range: range }, signal }));
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

test('requests exact inclusive segments, verifies each digest and emits ordered chunks within the transfer budget', async () => {
  const ranges: (string | undefined)[] = [];
  await withServer(({ headers }, response) => {
    ranges.push(headers.range);
    const first = headers.range === 'bytes=0-2';
    response.writeHead(206, { 'Content-Range': first ? 'bytes 0-2/5' : 'bytes 3-4/5' });
    response.end(first ? 'abc' : 'de');
  }, async request => {
    const source = createHttpRangeArtifactSource({ byteLength: 5, segmentBytes: 3, maxConcurrentRequests: 2,
      maxBufferedBytes: 5, segmentSha256: [digest('abc'), digest('de')], request });
    const sink = target(), expected = { byteLength: 5, sha256: digest('abcde') };
    await expect(transferArtifactStream({ source, sink, session: session(), expected }))
      .resolves.toEqual({ status: 'committed', ...expected });
    expect(sink.writes).toEqual(['ab', 'c', 'de']);
    expect(sink.commit).toHaveBeenCalledOnce();
  });
  expect(ranges.sort()).toEqual(['bytes=0-2', 'bytes=3-4']);
});

test('resumes at an unaligned absolute offset and verifies only the suffix segments', async () => {
  const ranges: (string | undefined)[] = [];
  await withServer(({ headers }, response) => {
    ranges.push(headers.range);
    const first = headers.range === 'bytes=3-6';
    response.writeHead(206, { 'Content-Range': first ? 'bytes 3-6/10' : 'bytes 7-9/10', ETag: '"v1"' });
    response.end(first ? 'defg' : 'hij');
  }, async transport => {
    const request = vi.fn(transport);
    const source = createHttpRangeArtifactSource({ byteLength: 10, startOffset: 3, segmentBytes: 4,
      maxConcurrentRequests: 2, maxBufferedBytes: 7, expectedETag: '"v1"',
      segmentSha256: [digest('defg'), digest('hij')], request });
    const sink = target();
    await expect(transferArtifactStream({ session: session(), source, sink }))
      .resolves.toEqual({ status: 'committed', byteLength: 7, sha256: digest('defghij') });
    expect(sink.writes).toEqual(['de', 'fg', 'hi', 'j']);
    expect(request.mock.calls.map(([{ index }]) => index)).toEqual([0, 1]);
  });
  expect(ranges.sort()).toEqual(['bytes=3-6', 'bytes=7-9']);
});

test('a resumed source checks its suffix digest and cannot satisfy a whole-file expectation alone', async () => {
  const options = { ...single, byteLength: 10, startOffset: 7,
    async request() { return new Response('hij', { status: 206, headers: { 'Content-Range': 'bytes 7-9/10' } }); } };
  const batch = session(), first = target(), second = target();
  const badSegment = createHttpRangeArtifactSource({ ...options, segmentSha256: [digest('abc')] });
  await expect(transferArtifactStream({ session: batch, source: badSegment, sink: first }))
    .rejects.toMatchObject({ code: 'SOURCE_FAILED', commit: 'not-started' });
  expect(first.writes).toEqual([]);
  const suffix = createHttpRangeArtifactSource({ ...options, segmentSha256: [digest('hij')] });
  const whole = { byteLength: 10, sha256: digest('abcdefghij') };
  await expect(transferArtifactStream({ session: batch, source: suffix, sink: second, expected: whole }))
    .rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH', commit: 'not-started' });
  expect(second.writes).toEqual(['hi', 'j']);
  expect(second.commit).not.toHaveBeenCalled();
});

test.each([
  [200, 'bytes 0-2/3', 'abc'],
  [416, 'bytes */3', ''],
  [206, '', 'abc'],
  [206, 'bytes 1-2/3', 'abc'],
  [206, 'bytes 0-1/3', 'abc'],
  [206, 'bytes 0-2/4', 'abc'],
  [206, 'bytes 0-2/*', 'abc'],
  [206, 'bytes 0-2/3, bytes 0-2/3', 'abc'],
  [206, 'bytes 0-2/3', 'ab'],
  [206, 'bytes 0-2/3', 'abcd'],
] as const)('rejects status %s, interval "%s" or invalid chunked body "%s" without a retry', async (status, range, content) => {
  const handler: RequestListener = (_, response) => {
    response.writeHead(status, range ? { 'Content-Range': range } : {});
    response.write(content.slice(0, 1));
    response.end(content.slice(1));
  };
  await withServer(handler, async transport => {
    const request = vi.fn(transport), sink = target();
    const source = createHttpRangeArtifactSource({ ...single, request });
    await expect(transferArtifactStream({ source, sink, session: session() }))
      .rejects.toMatchObject({ code: 'SOURCE_FAILED', commit: 'not-started', cleanup: 'complete' });
    expect(request).toHaveBeenCalledOnce();
    expect(sink.writes).toEqual([]);
    expect(sink.commit).not.toHaveBeenCalled();
    expect(sink.abort).toHaveBeenCalledOnce();
  });
});

test('does not write an interrupted segment even when its advertised size is correct', async () => {
  await withServer((_, response) => {
    response.writeHead(206, { 'Content-Range': 'bytes 0-2/3', 'Content-Length': 3 });
    response.write('a', () => response.destroy());
  }, async request => {
    const source = createHttpRangeArtifactSource({ ...single, request }), sink = target();
    await expect(transferArtifactStream({ source, sink, session: session() }))
      .rejects.toMatchObject({ code: 'SOURCE_FAILED', commit: 'not-started', cleanup: 'complete' });
    expect(sink.writes).toEqual([]);
    expect(sink.abort).toHaveBeenCalledOnce();
  });
});

test('cancels a pending body read and closes the connection on abort', async () => {
  const controller = new AbortController(), closed = vi.fn();
  let body: ReadableStream<Uint8Array> | null = null;
  let reading = false;
  await withServer((_, response) => {
    response.on('close', closed);
    response.writeHead(206, { 'Content-Range': 'bytes 0-2/3' });
    response.write('a');
  }, async transport => {
    const source = createHttpRangeArtifactSource({ ...single, async request(input) {
      const response = await transport(input);
      body = response.body;
      setImmediate(() => {
        reading = body?.locked === true;
        controller.abort('private reason');
      });
      return response;
    } });
    const sink = target(), batch = session();
    await expect(transferArtifactStream({ source, sink, session: batch, signal: controller.signal }))
      .rejects.toMatchObject({ code: 'OPERATION_ABORTED', commit: 'not-started', cleanup: 'complete' });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(reading).toBe(true);
    expect(body).toMatchObject({ locked: false });
    expect(sink.writes).toEqual([]);
    expect(sink.abort).toHaveBeenCalledOnce();
    await expect(verifyArtifactStream({ session: batch, expected: abc, source: {
      async *open() { yield Uint8Array.of(97, 98); yield Uint8Array.of(99); },
    } })).resolves.toEqual(abc);
  });
});

test('rejects a bad segment before writing and a bad file digest before commit', async () => {
  const ranges: (string | undefined)[] = [];
  await withServer(({ headers }, response) => {
    ranges.push(headers.range);
    response.writeHead(206, { 'Content-Range': 'bytes 0-2/3' });
    response.end('abd');
  }, async request => {
    const first = target(), second = target();
    const bySegment = createHttpRangeArtifactSource({ ...single, request, segmentSha256: [abc.sha256] });
    await expect(transferArtifactStream({ source: bySegment, sink: first, session: session(), expected: abc }))
      .rejects.toMatchObject({ code: 'SOURCE_FAILED', commit: 'not-started', cleanup: 'complete' });
    expect(first.writes).toEqual([]);
    expect(ranges).toEqual(['bytes=0-2']);
    const byFile = createHttpRangeArtifactSource({ ...single, request, segmentSha256: [digest('abd')] });
    await expect(transferArtifactStream({ source: byFile, sink: second, session: session(), expected: abc }))
      .rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH', commit: 'not-started', cleanup: 'complete' });
    expect(second.writes).toEqual(['ab', 'd']);
    expect(ranges).toEqual(['bytes=0-2', 'bytes=0-2']);
    for (const sink of [first, second]) {
      expect(sink.commit).not.toHaveBeenCalled();
      expect(sink.abort).toHaveBeenCalledOnce();
    }
  });
});

test('charges actual file and session bytes before each write', async () => {
  await withServer((_, response) => {
    response.writeHead(206, { 'Content-Range': 'bytes 0-2/3' });
    response.end('abc');
  }, async request => {
    const source = createHttpRangeArtifactSource({ ...single, request });
    for (const [limits, code] of [[{ maxFileBytes: 1 }, 'FILE_BYTE_LIMIT'], [{ maxTotalBytes: 1 }, 'TOTAL_BYTE_LIMIT']] as const) {
      const sink = target();
      await expect(transferArtifactStream({ source, sink, session: session(limits) }))
        .rejects.toMatchObject({ code, commit: 'not-started', cleanup: 'complete' });
      expect(sink.writes).toEqual(['a']);
      expect(sink.commit).not.toHaveBeenCalled();
    }
  });
});
