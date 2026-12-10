import { consumeBytes } from './consume.js';
import type { ByteReadOptions, ByteSource } from './contracts.js';

const initialCapacity = 1024;

export async function collectBytes(source: ByteSource, options: ByteReadOptions): Promise<Uint8Array> {
  const { maxBytes, expectedBytes } = options;
  let output: Uint8Array | undefined;
  let offset = 0;
  const size = await consumeBytes(source, options, chunk => {
    const end = offset + chunk.byteLength;
    if (!output || end > output.byteLength) {
      const proposed = Math.max(end, output ? output.byteLength * 2 : initialCapacity);
      const grown = new Uint8Array(expectedBytes ?? Math.min(maxBytes, proposed));
      if (output) grown.set(output.subarray(0, offset));
      output = grown;
    }
    output.set(chunk, offset);
    offset = end;
  });
  return output?.subarray(0, size) ?? new Uint8Array(0);
}
