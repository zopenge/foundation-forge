import type { ByteCleanup, ByteCloseStatus, ByteReader, ByteReleaseStatus, ByteSource } from './contracts.js';

function release(reader: ByteReader): ByteReleaseStatus {
  try {
    const releaseReader = reader.release;
    if (!releaseReader) return { status: 'not_applicable' };
    releaseReader.call(reader);
    return { status: 'released' };
  } catch (cause) {
    return { status: 'failed', cause };
  }
}

async function cancel(reader: ByteReader, method: NonNullable<ByteReader['cancel']>, reason: unknown): Promise<ByteCloseStatus> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = method.call(reader, reason);
    const expired = new Promise<ByteCloseStatus>(resolve => {
      deadline = setTimeout(() => resolve({ status: 'unverified', reason: 'timeout' }), 1000);
    });
    const confirmation = Promise.resolve(result).then<ByteCloseStatus, ByteCloseStatus>(
      status => status === 'source_closed' || status === 'iterator_terminated'
        ? { status }
        : { status: 'unverified', reason: 'unconfirmed' },
      (cause: unknown) => ({ status: 'unverified', reason: 'failed', cause }),
    );
    return await Promise.race([confirmation, expired]);
  } catch (cause) {
    return { status: 'unverified', reason: 'failed', cause };
  } finally {
    clearTimeout(deadline);
  }
}

export async function finishReader(reader: ByteReader, eof: boolean, reason?: unknown): Promise<ByteCleanup> {
  let cancelRequested = false;
  let closing: ByteCloseStatus | Promise<ByteCloseStatus> = { status: 'eof' };
  if (!eof) {
    try {
      const method = reader.cancel;
      cancelRequested = method !== undefined;
      closing = method ? cancel(reader, method, reason) : { status: 'unverified', reason: 'unsupported' };
    } catch (cause) {
      closing = { status: 'unverified', reason: 'failed', cause };
    }
  }
  const released = release(reader);
  return { cancelRequested, close: await closing, release: released };
}

export async function closeByteSource(source: ByteSource, reason?: unknown): Promise<ByteCleanup> {
  try {
    return await finishReader(source(), false, reason);
  } catch (cause) {
    return { cancelRequested: false, close: { status: 'unverified', reason: 'failed', cause }, release: { status: 'not_applicable' } };
  }
}
