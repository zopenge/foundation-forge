import {
  ByteStreamError, closeByteSource, collectBytes, consumeBytes, fromReadableStream,
  type ByteCleanup, type ByteReadOptions, type ByteSource,
} from '@openge/forge-byte-stream';

const source: ByteSource = fromReadableStream(new ReadableStream<Uint8Array>());
const options: ByteReadOptions = { maxBytes: 2, signal: new AbortController().signal };
const output: Promise<Uint8Array> = collectBytes(source, options);
const size: Promise<number> = consumeBytes(source, options, chunk => { void chunk.byteLength; });
const cleaned: Promise<ByteCleanup> = closeByteSource(source);
const error: ByteStreamError = new ByteStreamError('READ_FAILED');
export { cleaned, error, output, size };
