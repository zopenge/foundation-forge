import { describe, expect, it, vi } from 'vitest';
import { ByteStreamError, closeByteSource, collectBytes, consumeBytes, fromAsyncIterable, fromReadableStream } from '../src/index.js';

const bytes = (...values: number[]) => Uint8Array.of(...values);

function source(...chunks: Uint8Array[]) {
  return fromAsyncIterable((async function* () { yield* chunks; })());
}

function pendingRead() {
  let fail: (cause: Error) => void = () => { throw new Error('No pending read'); };
  const promise = new Promise<IteratorResult<Uint8Array>>((_, reject) => { fail = reject; });
  return { promise, fail };
}

describe('bounded bytes', () => {
  it('validates options and checks abort before acquiring the source', async () => {
    const acquire = vi.fn(() => { throw new Error('should remain unopened'); });
    for (const maxBytes of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(collectBytes(acquire, { maxBytes })).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    }
    for (const expectedBytes of [-1, 1.5, NaN, 5]) {
      await expect(collectBytes(acquire, { maxBytes: 4, expectedBytes })).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    }
    expect(acquire).not.toHaveBeenCalled();
  });

  it('cancels and releases an acquired source when a valid operation starts already aborted', async () => {
    const cause = new Error('stopped');
    const read = vi.fn(() => ({ done: true as const }));
    const cancel = vi.fn(() => 'source_closed' as const);
    const release = vi.fn();
    await expect(collectBytes(() => ({ read, cancel, release }), { maxBytes: 4, signal: AbortSignal.abort(cause) }))
      .rejects.toMatchObject({
        code: 'ABORTED', cause,
        cleanup: { cancelRequested: true, close: { status: 'source_closed' }, release: { status: 'released' } },
      });
    expect(read).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledExactlyOnceWith(cause);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('does not allocate for empty chunks and reads through EOF at the budget', async () => {
    expect(await collectBytes(source(bytes(), bytes()), { maxBytes: 0, expectedBytes: 0 })).toEqual(bytes());
    const result = await collectBytes(source(bytes(1, 2), bytes(), bytes(3), bytes()), { maxBytes: 3 });
    expect(result).toEqual(bytes(1, 2, 3));
    await expect(collectBytes(source(bytes(1, 2, 3), bytes(4)), { maxBytes: 3, expectedBytes: 3 }))
      .rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('distinguishes short EOF and excessive expected length below the budget', async () => {
    const web = (chunk: Uint8Array) => fromReadableStream(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(chunk); controller.close(); },
    }));
    await expect(collectBytes(web(bytes(1)), { maxBytes: 4, expectedBytes: 2 }))
      .rejects.toMatchObject({ code: 'LENGTH_SHORT', cleanup: { cancelRequested: false, close: { status: 'eof' } } });
    await expect(collectBytes(web(bytes(1, 2, 3)), { maxBytes: 4, expectedBytes: 2 }))
      .rejects.toMatchObject({ code: 'LENGTH_LONG', cleanup: { cancelRequested: true, close: { status: 'source_closed' } } });
    await expect(collectBytes(source(bytes(1, 2, 3)), { maxBytes: 4, expectedBytes: 2 }))
      .rejects.toMatchObject({ code: 'LENGTH_LONG', cleanup: { cancelRequested: true, close: { status: 'iterator_terminated' } } });
  });

  it('detaches each reused Web response chunk and unlocks the stream at EOF', async () => {
    const scratch = new Uint8Array(1);
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        scratch[0] = (scratch[0] ?? 0) + 1;
        controller.enqueue(scratch);
        if (scratch[0] === 2) controller.close();
      },
    }, { highWaterMark: 0 }));
    const stream = response.body;
    if (!stream) throw new Error('MISSING_TEST_BODY');
    const result = await collectBytes(fromReadableStream(stream), { maxBytes: 5 });
    scratch.fill(0);
    expect(result).toEqual(bytes(1, 2));
    expect(stream.locked).toBe(false);
  });

  it('keeps the byte limit error and releases the Web lock even if cancellation fails', async () => {
    const fault = new Error('CLOSE_FAILED');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes(1, 2)); },
      cancel() { throw fault; },
    });
    await expect(collectBytes(fromReadableStream(stream), { maxBytes: 1 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      cleanup: {
        cancelRequested: true,
        close: { status: 'unverified', reason: 'failed', cause: fault },
        release: { status: 'released' },
      },
    });
    expect(stream.locked).toBe(false);
  });

  it('copies reused input into a single exact buffer for a known length', async () => {
    const chunk = bytes(1, 2);
    const input = fromAsyncIterable((async function* () {
      yield chunk;
      chunk.set([3, 4]);
      yield chunk;
      chunk.fill(0);
    })());
    const result = await collectBytes(input, { maxBytes: 20, expectedBytes: 4 });
    expect(result).toEqual(bytes(1, 2, 3, 4));
    expect(result.buffer.byteLength).toBe(4);
    expect(result.buffer).not.toBe(chunk.buffer);
  });

  it('grows a small unknown-length result geometrically within the budget', async () => {
    const result = await collectBytes(source(bytes(1, 2), bytes(3)), { maxBytes: Number.MAX_SAFE_INTEGER });
    expect(result).toEqual(bytes(1, 2, 3));
    expect(result.buffer.byteLength).toBeLessThanOrEqual(1024);
    const grown = await collectBytes(source(new Uint8Array(1024), new Uint8Array(600).fill(1)), { maxBytes: 1700 });
    expect(grown.byteLength).toBe(1624);
    expect(grown.buffer.byteLength).toBeLessThanOrEqual(1700);
    expect(grown.at(1023)).toBe(0);
    expect(grown.at(1623)).toBe(1);
  });

  it('borrows chunks synchronously and never delivers a chunk that exceeds the limit', async () => {
    const first = bytes(1);
    const chunks: Uint8Array[] = [];
    const collect = (chunk: Uint8Array): undefined => { chunks.push(chunk); };
    expect(await consumeBytes(source(first, bytes(2)), { maxBytes: 2 }, collect)).toBe(2);
    expect(chunks[0]).toBe(first);
    chunks.length = 0;
    await expect(consumeBytes(source(first, bytes(2)), { maxBytes: 1 }, collect))
      .rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(chunks).toEqual([first]);
  });

  it('preserves the read failure alongside independent cancel and release failures', async () => {
    const cause = new Error('read failed');
    const cancelError = new Error('cancel failed');
    const releaseError = new Error('release failed');
    const cancel = vi.fn(() => { throw cancelError; });
    const release = vi.fn(() => { throw releaseError; });
    await expect(collectBytes(() => ({ read() { throw cause; }, cancel, release }), { maxBytes: 2 }))
      .rejects.toMatchObject({
        code: 'READ_FAILED', cause,
        cleanup: { close: { status: 'unverified', reason: 'failed', cause: cancelError }, release: { status: 'failed', cause: releaseError } },
      });
    expect(cancel).toHaveBeenCalledExactlyOnceWith(cause);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('reports acquisition, consumer, and EOF release failure at their boundaries', async () => {
    const cause = new Error('failed');
    await expect(collectBytes(() => { throw cause; }, { maxBytes: 2 }))
      .rejects.toMatchObject({ code: 'READ_FAILED', cause });
    await expect(consumeBytes(source(bytes(1)), { maxBytes: 2 }, () => { throw cause; }))
      .rejects.toMatchObject({ code: 'CONSUME_FAILED', cause, cleanup: { close: { status: 'iterator_terminated' } } });
    await expect(collectBytes(() => ({ read: () => ({ done: true }), release() { throw cause; } }), { maxBytes: 2 }))
      .rejects.toMatchObject({ code: 'RELEASE_FAILED', cause, cleanup: { cancelRequested: false, close: { status: 'eof' } } });
  });

  it('preserves a read rejection that wins before abort is dispatched', async () => {
    const cause = new Error('failed first');
    const controller = new AbortController();
    const result = collectBytes(() => ({
      read() {
        queueMicrotask(() => controller.abort());
        throw cause;
      },
    }), { maxBytes: 2, signal: controller.signal });
    await expect(result).rejects.toMatchObject({ code: 'READ_FAILED', cause });
  });

  it('checks abort immediately before handing off a completed read', async () => {
    const controller = new AbortController();
    const cause = new Error('cancelled after the read fulfilled');
    const delivered = vi.fn(() => undefined);
    const result = consumeBytes(() => ({
      read() {
        // 让取消发生在读取成功之后、消费方接收字节之前。
        queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => controller.abort(cause)))));
        return { done: false, value: bytes(1) };
      },
    }), { maxBytes: 1, signal: controller.signal }, delivered);
    await expect(result).rejects.toMatchObject({ code: 'ABORTED', cause });
    expect(delivered).not.toHaveBeenCalled();
  });

  it('does not inspect an iterator return accessor after natural EOF', async () => {
    const input = fromAsyncIterable({
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: true, value: undefined }),
        get return(): never { throw new Error('return accessor should be unused'); },
      }),
    });
    expect(await collectBytes(input, { maxBytes: 0 })).toEqual(bytes());
  });

  it('observes abort while another listener stops propagation on the original signal', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const controller = new AbortController();
    controller.signal.addEventListener('abort', event => event.stopImmediatePropagation());
    const cause = new Error('stop');
    const result = collectBytes(fromReadableStream(stream), { maxBytes: 2, signal: controller.signal });
    const check = expect(result).rejects.toMatchObject({
      code: 'ABORTED', cause, cleanup: { cancelRequested: true, release: { status: 'released' } },
    });
    controller.abort(cause);
    await check;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(cause);
    expect(stream.locked).toBe(false);
  }, 1000);

  it('releases a Web reader while cancellation is pending and reports the deadline', async () => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn(() => new Promise<void>(() => {}));
      const stream = new ReadableStream<Uint8Array>({ cancel });
      const controller = new AbortController();
      const cause = new Error('stop');
      const result = collectBytes(fromReadableStream(stream), { maxBytes: 2, signal: controller.signal });
      const check = expect(result).rejects.toMatchObject({
        code: 'ABORTED', cause, cleanup: { close: { status: 'unverified', reason: 'timeout' }, release: { status: 'released' } },
      });
      expect(stream.locked).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      controller.abort(cause);
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.locked).toBe(false);
      expect(cancel).toHaveBeenCalledExactlyOnceWith(cause);
      await vi.advanceTimersByTimeAsync(1000);
      await check;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles late read and return rejections after abort and removes the abort listener', async () => {
    vi.useFakeTimers();
    try {
      const read = pendingRead();
      const close = pendingRead();
      const end = vi.fn(() => close.promise);
      const controller = new AbortController();
      const effectiveSignal = AbortSignal.any([controller.signal]);
      const any = vi.spyOn(AbortSignal, 'any').mockReturnValueOnce(effectiveSignal);
      const remove = vi.spyOn(effectiveSignal, 'removeEventListener');
      const input = fromAsyncIterable({ [Symbol.asyncIterator]: () => ({ next: () => read.promise, return: end }) });
      const check = expect(collectBytes(input, { maxBytes: 2, signal: controller.signal }))
        .rejects.toMatchObject({ code: 'ABORTED', cleanup: { close: { status: 'unverified', reason: 'timeout' } } });
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      await check;
      read.fail(new Error('late read'));
      close.fail(new Error('late close'));
      await vi.advanceTimersByTimeAsync(0);
      expect(end).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
      any.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes unopened sources and distinguishes confirmed closure from iterator return', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const cause = new Error('response rejected');
    const web = fromReadableStream(stream);
    expect(stream.locked).toBe(false);
    expect(await closeByteSource(web, cause)).toEqual({
      cancelRequested: true, close: { status: 'source_closed' }, release: { status: 'released' },
    });
    expect(cancel).toHaveBeenCalledExactlyOnceWith(cause);
    expect(stream.locked).toBe(false);
    expect(await closeByteSource(source(bytes(1)))).toMatchObject({ close: { status: 'iterator_terminated' } });
    expect(await closeByteSource(() => ({ read: () => ({ done: true }) })))
      .toMatchObject({ cancelRequested: false, close: { status: 'unverified', reason: 'unsupported' } });
    expect(await closeByteSource(() => { throw cause; }))
      .toMatchObject({ cancelRequested: false, close: { status: 'unverified', reason: 'failed', cause } });
    expect(await closeByteSource(fromAsyncIterable({
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: false, value: bytes(1) }), return: async () => ({ done: false, value: bytes(2) }) }),
    }))).toMatchObject({ close: { status: 'unverified', reason: 'unconfirmed' } });
    await expect(collectBytes(() => ({ read() { throw cause; } }), { maxBytes: 1 })).rejects.toBeInstanceOf(ByteStreamError);
  });
});
