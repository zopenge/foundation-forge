import { Inflate } from 'fflate';

import { zipArchiveErrorCodes, type ZipArchiveEntryMetadata } from './contracts.js';
import { ZipArchiveError } from './errors.js';

type PayloadMetadata = Omit<ZipArchiveEntryMetadata, 'kind'>;
type YieldIfNeeded = () => Promise<void> | undefined;

const compressedChunkBytes = 4_096;
const copyChunkBytes = 256 * 1024;
const yieldAfterMs = 8;

export function decodePayload(
  source: Uint8Array,
  entry: PayloadMetadata,
  budget: number,
): Uint8Array<ArrayBuffer> {
  const destination = new PayloadDestination(entry, budget);
  if (entry.compression === 'store') {
    destination.append(source);
  } else {
    try {
      // 不能使用受声明长度限制的 inflateSync(out)，否则真实输出可能被截断。
      const inflater = new Inflate(chunk => destination.append(chunk));
      for (let from = 0; from < source.length; from += compressedChunkBytes) {
        const end = Math.min(from + compressedChunkBytes, source.length);
        inflater.push(source.subarray(from, end), end === source.length);
      }
    } catch (error) {
      throw payloadError(entry, error);
    }
  }
  return destination.finish();
}

export async function decodePayloadAsync(
  source: Uint8Array,
  entry: PayloadMetadata,
  budget: number,
  yieldIfNeeded: YieldIfNeeded,
): Promise<Uint8Array<ArrayBuffer>> {
  const destination = new PayloadDestination(entry, budget);
  if (entry.compression === 'store') {
    for (let from = 0; from < source.length; from += copyChunkBytes) {
      destination.append(source.subarray(from, from + copyChunkBytes));
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
  } else {
    await inflateStream(source, destination, entry, yieldIfNeeded);
  }
  return destination.finish();
}

async function inflateStream(
  source: Uint8Array,
  destination: PayloadDestination,
  entry: PayloadMetadata,
  yieldIfNeeded: YieldIfNeeded,
): Promise<void> {
  let transform: DecompressionStream;
  try {
    transform = new DecompressionStream('deflate-raw');
  } catch (error) {
    throw payloadError(entry, error);
  }
  const input = byteChunks(source);
  const reader = transform.readable.getReader();
  const piping = input.pipeTo(transform.writable).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      destination.append(item.value);
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
    const piped = await piping;
    if (!piped.ok) throw piped.error;
  } catch (error) {
    const [cancelled, piped] = await Promise.allSettled([reader.cancel(error), piping]);
    const closeErrors: unknown[] = [];
    if (cancelled.status === 'rejected' && cancelled.reason !== error) closeErrors.push(cancelled.reason);
    if (piped.status === 'fulfilled' && !piped.value.ok && piped.value.error !== error) closeErrors.push(piped.value.error);
    if (closeErrors.length > 0) {
      const failure = payloadError(entry, error);
      throw new ZipArchiveError(failure.code, failure.details, new AggregateError([failure, ...closeErrors]));
    }
    throw payloadError(entry, error);
  } finally {
    reader.releaseLock();
  }
}

function byteChunks(source: Uint8Array): ReadableStream<Uint8Array<ArrayBuffer>> {
  let from = 0;
  return new ReadableStream({
    pull(controller) {
      if (from >= source.length) {
        controller.close();
        return;
      }
      const length = Math.min(compressedChunkBytes, source.length - from);
      const offset = source.byteOffset + from;
      const buffer = source.buffer;
      const chunk = buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer, offset, length)
        : new Uint8Array(new Uint8Array(buffer, offset, length));
      from += length;
      controller.enqueue(chunk);
    },
  }, { highWaterMark: 0 });
}

export function makeYield(): YieldIfNeeded {
  let deadline = performance.now() + yieldAfterMs;
  return () => {
    if (performance.now() < deadline) return undefined;
    return new Promise(resolve => {
      setTimeout(() => {
        deadline = performance.now() + yieldAfterMs;
        resolve();
      }, 0);
    });
  };
}

function payloadError(entry: PayloadMetadata, error: unknown): ZipArchiveError {
  return error instanceof ZipArchiveError
    ? error
    : new ZipArchiveError(zipArchiveErrorCodes.decompressionFailed, { path: entry.path }, error);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

class PayloadDestination {
  readonly #bytes: Uint8Array<ArrayBuffer>;
  #size = 0;
  #crc = 0xffffffff;

  constructor(readonly entry: PayloadMetadata, readonly budget: number) {
    this.#bytes = new Uint8Array(entry.uncompressedBytes);
  }

  append(chunk: Uint8Array): void {
    const size = this.#size + chunk.byteLength;
    if (size > this.budget || size > this.#bytes.byteLength) throw this.sizeMismatch(size);
    this.#bytes.set(chunk, this.#size);
    let crc = this.#crc;
    for (let index = 0; index < chunk.length; index += 1) {
      crc = (crcTable[(crc ^ (chunk[index] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
    }
    this.#crc = crc;
    this.#size = size;
  }

  finish(): Uint8Array<ArrayBuffer> {
    if (this.#size !== this.#bytes.byteLength) throw this.sizeMismatch(this.#size);
    if (((this.#crc ^ 0xffffffff) >>> 0) !== this.entry.crc32) {
      throw new ZipArchiveError(zipArchiveErrorCodes.crcMismatch, { path: this.entry.path });
    }
    return this.#bytes;
  }

  private sizeMismatch(actualBytes: number): ZipArchiveError {
    return new ZipArchiveError(zipArchiveErrorCodes.expandedSizeMismatch, {
      actualBytes, expectedBytes: this.#bytes.byteLength, maxBytes: this.budget, path: this.entry.path,
    });
  }
}
