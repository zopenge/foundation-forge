import { finishReader } from './cleanup.js';
import { ByteStreamError } from './contracts.js';
import type { ByteChunkConsumer, ByteReadOptions, ByteReader, ByteReadResult, ByteSource } from './contracts.js';

function validateOptions({ maxBytes, expectedBytes }: ByteReadOptions): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 ||
      (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > maxBytes))) {
    throw new ByteStreamError('INVALID_OPTIONS');
  }
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new ByteStreamError('ABORTED', signal.reason);
}

function acquire(source: ByteSource): ByteReader {
  try {
    return source();
  } catch (cause) {
    throw new ByteStreamError('READ_FAILED', cause);
  }
}

async function readWithSignal(reader: ByteReader, signal: AbortSignal): Promise<ByteReadResult> {
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<ByteReadResult>((resolve, reject) => {
      // 每次读取单独监听，迟到的读取拒绝仍由此处处理。
      onAbort = () => reject(new ByteStreamError('ABORTED', signal.reason));
      signal.addEventListener('abort', onAbort, { once: true });
      const rejectRead = (cause: unknown) => reject(new ByteStreamError('READ_FAILED', cause));
      try {
        void Promise.resolve(reader.read()).then(resolve, rejectRead);
      } catch (cause) {
        rejectRead(cause);
      }
    });
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function readNext(reader: ByteReader, signal?: AbortSignal): Promise<ByteReadResult> {
  checkAbort(signal);
  if (signal) return readWithSignal(reader, signal);
  try {
    return await reader.read();
  } catch (cause) {
    throw new ByteStreamError('READ_FAILED', cause);
  }
}

function deliver(onChunk: ByteChunkConsumer, chunk: Uint8Array) {
  try {
    onChunk(chunk);
  } catch (cause) {
    throw new ByteStreamError('CONSUME_FAILED', cause);
  }
}

export async function consumeBytes(source: ByteSource, options: ByteReadOptions, onChunk: ByteChunkConsumer): Promise<number> {
  validateOptions(options);
  const { maxBytes, expectedBytes } = options;
  // 自有信号的取消不受外部事件监听器的传播控制影响。
  const signal = options.signal && AbortSignal.any([options.signal]);
  const reader = acquire(source);
  let total = 0;
  let eof = false;
  try {
    while (!eof) {
      const result = await readNext(reader, signal);
      eof = result.done;
      checkAbort(signal);
      if (result.done) {
        if (expectedBytes !== undefined && total !== expectedBytes) throw new ByteStreamError('LENGTH_SHORT');
      } else {
        const size = result.value.byteLength;
        if (size > maxBytes - total) throw new ByteStreamError('LIMIT_EXCEEDED');
        total += size;
        if (expectedBytes !== undefined && total > expectedBytes) throw new ByteStreamError('LENGTH_LONG');
        if (size > 0) deliver(onChunk, result.value);
      }
    }
  } catch (error) {
    const failure = error instanceof ByteStreamError ? error : new ByteStreamError('READ_FAILED', error);
    const reason: unknown = Object.hasOwn(failure, 'cause') ? failure.cause : failure;
    const cleanup = await finishReader(reader, eof, reason);
    throw new ByteStreamError(failure.code, failure.cause, cleanup);
  }
  const cleanup = await finishReader(reader, true);
  if (cleanup.release.status === 'failed') {
    throw new ByteStreamError('RELEASE_FAILED', cleanup.release.cause, cleanup);
  }
  return total;
}
