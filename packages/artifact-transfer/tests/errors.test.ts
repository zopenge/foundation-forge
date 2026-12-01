import { expect, test, vi } from 'vitest';
import { ArtifactTransferError, createArtifactTransferSession, transferArtifactStream, type ArtifactStreamSink, type ArtifactStreamSource } from '../src/index.js';

const limits = { maxFiles: 5, maxConcurrentFiles: 2, maxFileBytes: 8, maxTotalBytes: 8,
  maxChunkBytes: 4, timeoutMilliseconds: 1500, closeTimeoutMilliseconds: 100 };
const source: ArtifactStreamSource = { async *open() { yield Uint8Array.of(42); } };
const sink = (): ArtifactStreamSink => ({ async write() {}, async commit() {}, async abort() {} });

test('keeps the source and sink closed for an invalid session, expectation or pre-aborted signal', async () => {
  for (const changes of [{ timeoutMilliseconds: 0 }, { maxFileBytes: -1 }, { maxConcurrentFiles: 1.5 }, { closeTimeoutMilliseconds: 2 ** 32 }]) {
    expect(() => createArtifactTransferSession({ ...limits, ...changes })).toThrowError(expect.objectContaining({ code: 'INVALID_OPTIONS' }));
  }
  const input = { open: vi.fn(source.open) }, target = { ...sink(), abort: vi.fn(sink().abort) };
  const session = createArtifactTransferSession(limits);
  await expect(transferArtifactStream({ session: { limits }, source: input, sink: target })).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  await expect(transferArtifactStream({ session, source: input, sink: target, expected: { sha256: 'bad', byteLength: 1 } })).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  await expect(transferArtifactStream({ session, source: input, sink: target, signal: AbortSignal.abort('secret') })).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
  expect(input.open).not.toHaveBeenCalled();
  expect(target.abort).not.toHaveBeenCalled();
});

test('terminates a source of infinitely many empty chunks', async () => {
  let closed = false;
  const input: ArtifactStreamSource = { async *open(signal) {
    try { while (!signal.aborted) yield new Uint8Array(); } finally { closed = true; }
  } };
  await expect(transferArtifactStream({ session: createArtifactTransferSession({ ...limits, timeoutMilliseconds: 30 }), source: input, sink: sink() }))
    .rejects.toMatchObject({ code: 'OPERATION_TIMEOUT', cleanup: 'complete' });
  expect(closed).toBe(true);
});

test('reports a write failure once and waits for both iterator and sink cleanup', async () => {
  let closed = false;
  const input: ArtifactStreamSource = { async *open() { try { yield Uint8Array.of(1); } finally { closed = true; } } };
  const target = { ...sink(), write: vi.fn(async () => { throw Error('private payload'); }), abort: vi.fn(sink().abort) };
  await expect(transferArtifactStream({ session: createArtifactTransferSession(limits), source: input, sink: target }))
    .rejects.toMatchObject({ code: 'WRITE_FAILED', cleanup: 'complete', commit: 'not-started' });
  expect(closed).toBe(true);
  expect(target.write).toHaveBeenCalledTimes(1);
  expect(target.abort).toHaveBeenCalledOnce();
});

test('a rejected close keeps the affected slot quarantined for this session', async () => {
  const session = createArtifactTransferSession({ ...limits, maxConcurrentFiles: 1 });
  const broken: ArtifactStreamSource = { async *open() { yield Uint8Array.of(1); throw Error('private read'); } };
  await expect(transferArtifactStream({ session, source: broken, sink: { ...sink(), async abort() { throw Error('cannot close'); } } }))
    .rejects.toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'failed' });
  await expect(transferArtifactStream({ session, source, sink: sink() })).rejects.toMatchObject({ code: 'CONCURRENCY_LIMIT' });
});

test('one sink has one owner and a second operation cannot abort the first', async () => {
  const session = createArtifactTransferSession(limits);
  let unblock!: () => void, started!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  const writing = new Promise<void>(resolve => { started = resolve; });
  const target = { ...sink(), abort: vi.fn(sink().abort), async write() { started(); await waiting; } };
  const first = transferArtifactStream({ session, source, sink: target });
  await writing;
  try {
    const second = transferArtifactStream({ session, source, sink: target });
    unblock();
    await expect(second).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    expect(target.abort).not.toHaveBeenCalled();
  } finally { unblock(); await first; }
});

test('preserves a source handle close failure reported at end of input', async () => {
  const input: ArtifactStreamSource = { async *open() {
    yield Uint8Array.of(1);
    throw new ArtifactTransferError('SOURCE_FAILED', 'not-started', 'failed');
  } };
  await expect(transferArtifactStream({ session: createArtifactTransferSession(limits), source: input, sink: sink() }))
    .rejects.toMatchObject({ code: 'SOURCE_FAILED', cleanup: 'failed' });
});
