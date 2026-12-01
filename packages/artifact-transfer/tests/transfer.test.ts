import { afterEach, expect, test, vi } from 'vitest';
import { createArtifactTransferSession, transferArtifactStream, verifyArtifactStream, type ArtifactStreamSink, type ArtifactStreamSource, type ArtifactTransferLimits } from '../src/index.js';

const limits: ArtifactTransferLimits = { maxFiles: 5, maxConcurrentFiles: 2, maxFileBytes: 8, maxTotalBytes: 12,
  maxChunkBytes: 4, timeoutMilliseconds: 2000, closeTimeoutMilliseconds: 200 };
const session = (changes: Partial<ArtifactTransferLimits> = {}) => createArtifactTransferSession({ ...limits, ...changes });
const abc = { byteLength: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
const source = (...chunks: Uint8Array[]): ArtifactStreamSource => ({
  async *open() { yield* chunks; },
});
const sink = (): ArtifactStreamSink => ({
  write: vi.fn(async () => {}), commit: vi.fn(async () => {}), abort: vi.fn(async () => {}),
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => vi.useRealTimers());

test.each([3, 4, 5])('checks the byte immediately below, at and above the per-file boundary (%i)', async length => {
  const target = sink(), batch = session({ maxFileBytes: 4, maxTotalBytes: 8 });
  const chunks = Array.from({ length }, () => Uint8Array.of(7));
  const work = transferArtifactStream({ session: batch, source: source(...chunks), sink: target });
  if (length <= 4) {
    await expect(work).resolves.toMatchObject({ status: 'committed', byteLength: length });
    expect(target.commit).toHaveBeenCalledOnce();
  } else {
    await expect(work).rejects.toMatchObject({ code: 'FILE_BYTE_LIMIT', commit: 'not-started', cleanup: 'complete' });
    expect(target.commit).not.toHaveBeenCalled();
    expect(target.abort).toHaveBeenCalledOnce();
  }
  expect(target.write).toHaveBeenCalledTimes(Math.min(length, 4));
});

test('the final byte of the shared budget is admissible, the next file cannot write even one byte', async () => {
  const batch = session({ maxTotalBytes: 4 });
  for (const length of [3, 1]) {
    await expect(transferArtifactStream({ session: batch, source: source(new Uint8Array(length)), sink: sink() }))
      .resolves.toMatchObject({ byteLength: length });
  }
  const overflow = sink();
  await expect(transferArtifactStream({ session: batch, source: source(Uint8Array.of(1)), sink: overflow }))
    .rejects.toMatchObject({ code: 'TOTAL_BYTE_LIMIT', commit: 'not-started' });
  expect(overflow.write).not.toHaveBeenCalled();
  expect(overflow.commit).not.toHaveBeenCalled();
});

test('an outstanding write reserves its bytes before a concurrent file can spend the shared limit', async () => {
  const batch = session({ maxTotalBytes: 4, maxConcurrentFiles: 2 });
  const entered = deferred(), release = deferred();
  const first = transferArtifactStream({ session: batch, source: source(Uint8Array.of(1, 2, 3)), sink: {
    ...sink(), async write() { entered.resolve(); await release.promise; },
  } });
  await entered.promise;
  try {
    await expect(transferArtifactStream({ session: batch, source: source(Uint8Array.of(4)), sink: sink() }))
      .resolves.toMatchObject({ byteLength: 1 });
    const overflow = sink();
    await expect(transferArtifactStream({ session: batch, source: source(Uint8Array.of(5)), sink: overflow }))
      .rejects.toMatchObject({ code: 'TOTAL_BYTE_LIMIT', commit: 'not-started' });
    expect(overflow.write).not.toHaveBeenCalled();
    expect(overflow.commit).not.toHaveBeenCalled();
  } finally { release.resolve(); await first; }
});

test('a zero byte budget admits an empty artifact and refuses the first nonempty chunk', async () => {
  const batch = session({ maxFileBytes: 0, maxTotalBytes: 0 });
  await expect(transferArtifactStream({ session: batch, source: source(), sink: sink() })).resolves.toMatchObject({ byteLength: 0 });
  const overflow = sink();
  await expect(transferArtifactStream({ session: batch, source: source(Uint8Array.of(1)), sink: overflow }))
    .rejects.toMatchObject({ code: 'FILE_BYTE_LIMIT', commit: 'not-started' });
  expect(overflow.write).not.toHaveBeenCalled();
});

test('the read budget tracks the remaining bytes before each pull, including the final one-byte EOF probe', async () => {
  const observed: number[] = [];
  const input: ArtifactStreamSource = { async *open(_signal, budget) {
    if (!budget) throw Error('READ_BUDGET_REQUIRED');
    observed.push(budget.maxChunkBytes); yield Uint8Array.of(1, 2, 3);
    observed.push(budget.maxChunkBytes); yield Uint8Array.of(4);
    observed.push(budget.maxChunkBytes);
  } };
  await transferArtifactStream({ session: session({ maxFileBytes: 4 }), source: input, sink: sink() });
  expect(observed).toEqual([4, 1, 1]);
});

test('verifies actual bytes before commit and supports verify-only reads', async () => {
  const target = sink(), batch = session();
  const input = source(Uint8Array.of(97), Uint8Array.of(98, 99));
  const result = await transferArtifactStream({ session: batch, source: input, sink: target, expected: abc });
  expect(result).toEqual({ status: 'committed', ...abc });
  expect(target.commit).toHaveBeenCalledWith(abc, expect.any(AbortSignal));
  expect(target.abort).not.toHaveBeenCalled();
  await expect(verifyArtifactStream({ session: batch, source: input, expected: abc })).resolves.toEqual(abc);
});

test('takes a bounded chunk snapshot and applies backpressure to the source', async () => {
  const started = deferred(), proceed = deferred(), mutable = Uint8Array.of(97);
  let pulls = 0;
  const input: ArtifactStreamSource = { async *open() { pulls++; yield mutable; pulls++; yield Uint8Array.of(98, 99); } };
  const received: number[] = [], target = sink();
  target.write = async bytes => { if (!received.length) { started.resolve(); await proceed.promise; } received.push(...bytes); };
  const work = transferArtifactStream({ session: session(), source: input, sink: target, expected: abc });
  await started.promise;
  expect(pulls).toBe(1);
  mutable[0] = 0;
  proceed.resolve();
  await expect(work).resolves.toMatchObject(abc);
  expect(received).toEqual([97, 98, 99]);
});

test.each([
  [{ maxChunkBytes: 2 }, [Uint8Array.of(1, 2, 3)], 'CHUNK_BYTE_LIMIT'],
  [{ maxFileBytes: 3 }, [Uint8Array.of(1, 2), Uint8Array.of(3, 4)], 'FILE_BYTE_LIMIT'],
  [{ maxTotalBytes: 3 }, [Uint8Array.of(1, 2), Uint8Array.of(3, 4)], 'TOTAL_BYTE_LIMIT'],
] as const)('charges actual bytes and aborts before a limit-violating write', async (control, chunks, code) => {
  const target = sink();
  await expect(transferArtifactStream({ session: session(control), source: source(...chunks), sink: target }))
    .rejects.toMatchObject({ code, cleanup: 'complete', commit: 'not-started' });
  expect(target.write).toHaveBeenCalledTimes(chunks.length - 1);
  expect(target.commit).not.toHaveBeenCalled();
  expect(target.abort).toHaveBeenCalledTimes(1);
});

test('enforces a shared reservation across concurrent files and counts accepted work once', async () => {
  const entered = deferred(), next = deferred(), batch = session({ maxFiles: 2, maxConcurrentFiles: 1, maxTotalBytes: 3 });
  const first = transferArtifactStream({ session: batch, source: source(Uint8Array.of(1, 2)), sink: {
    ...sink(), async write() { entered.resolve(); await next.promise; },
  } });
  await entered.promise;
  const fresh = { open: vi.fn(source().open) };
  await expect(transferArtifactStream({ session: batch, source: fresh, sink: sink() })).rejects.toMatchObject({ code: 'CONCURRENCY_LIMIT' });
  expect(fresh.open).not.toHaveBeenCalled();
  next.resolve(); await first;
  await expect(transferArtifactStream({ session: batch, source: source(Uint8Array.of(1, 2)), sink: sink() })).rejects.toMatchObject({ code: 'TOTAL_BYTE_LIMIT' });
  await expect(transferArtifactStream({ session: batch, source: fresh, sink: sink() })).rejects.toMatchObject({ code: 'FILE_COUNT_LIMIT' });
  expect(fresh.open).not.toHaveBeenCalled();
});

test.each([[Uint8Array.of(97, 98)], [Uint8Array.of(97, 98, 99, 100)], [Uint8Array.of(97, 98, 100)]])('rejects truncation, extra bytes or a wrong digest before commit', async chunk => {
  const target = sink();
  await expect(transferArtifactStream({ session: session(), source: source(chunk), sink: target, expected: abc }))
    .rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH', cleanup: 'complete' });
  expect(target.commit).not.toHaveBeenCalled();
});

test('reports an unknown commit and failed cleanup without echoing provider errors or retrying', async () => {
  const target = sink();
  target.commit = vi.fn(async () => { throw Error('private-origin-and-token'); });
  target.abort = vi.fn(async () => { throw Error('private-cleanup'); });
  const work = transferArtifactStream({ session: session(), source: source(Uint8Array.of(1)), sink: target });
  await expect(work).rejects.toMatchObject({ code: 'COMMIT_UNKNOWN', commit: 'unknown', cleanup: 'failed' });
  const error = await work.catch((reason: unknown) => reason);
  expect(JSON.stringify(error)).not.toMatch(/private-/u);
  expect(target.commit).toHaveBeenCalledTimes(1);
  expect(target.abort).toHaveBeenCalledTimes(1);
});

test('bounds a stalled read and keeps the session slot until outstanding work and closure settle', async () => {
  vi.useFakeTimers();
  const entered = deferred(), finishRead = deferred(), closed = deferred(), stop = new AbortController();
  const batch = session({ maxConcurrentFiles: 1 });
  const input: ArtifactStreamSource = { open: () => ({
    [Symbol.asyncIterator]: () => ({
      async next() { entered.resolve(); await finishRead.promise; return { done: true, value: undefined }; },
      async return() { closed.resolve(); return { done: true, value: undefined }; },
    }),
  }) };
  const target = sink();
  const work = transferArtifactStream({ session: batch, source: input, sink: target, signal: stop.signal });
  const assertion = expect(work).rejects.toMatchObject({ code: 'OPERATION_ABORTED', cleanup: 'unknown', commit: 'not-started' });
  await entered.promise; stop.abort(); await closed.promise;
  await vi.advanceTimersByTimeAsync(limits.closeTimeoutMilliseconds + 1);
  await assertion;
  await expect(transferArtifactStream({ session: batch, source: source(), sink: sink() })).rejects.toMatchObject({ code: 'CONCURRENCY_LIMIT' });
  finishRead.resolve();
  await vi.advanceTimersByTimeAsync(1);
  await expect(transferArtifactStream({ session: batch, source: source(), sink: sink() })).resolves.toMatchObject({ byteLength: 0 });
  expect(target.commit).not.toHaveBeenCalled();
});
