import type { ByteSource } from './contracts.js';

export function fromReadableStream(stream: ReadableStream<Uint8Array>): ByteSource {
  return () => {
    const reader = stream.getReader();
    return {
      async read() {
        const result = await reader.read();
        return result.done ? { done: true } : { done: false, value: result.value };
      },
      async cancel(reason): Promise<'source_closed'> {
        await reader.cancel(reason);
        return 'source_closed';
      },
      release() { reader.releaseLock(); },
    };
  };
}

export function fromAsyncIterable(chunks: AsyncIterable<Uint8Array>): ByteSource {
  return () => {
    const iterator = chunks[Symbol.asyncIterator]();
    return {
      async read() {
        const result = await iterator.next();
        return result.done ? { done: true } : { done: false, value: result.value };
      },
      get cancel() {
        const close = iterator.return;
        if (!close) return undefined;
        return async (): Promise<'iterator_terminated' | undefined> => {
          if ((await close.call(iterator)).done) return 'iterator_terminated';
          return undefined;
        };
      },
    };
  };
}
