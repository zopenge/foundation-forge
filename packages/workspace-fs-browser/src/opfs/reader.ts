import { WorkspaceError } from '@openge/forge-workspace-fs';
import { createArtifactIntegrityAccumulator } from '@openge/forge-artifact-integrity/stream';
import type { Blocks } from './blocks.js';
import { type Committed, partBytes } from './catalog.js';
import type { OpfsReadOptions } from './contracts.js';

function range(size: number, { offset = 0, length = size - offset, chunkBytes = 64 * 1024 }: OpfsReadOptions) {
  if (![offset, length, chunkBytes].every(Number.isSafeInteger) || offset < 0 || length < 0
    || length > size - offset || chunkBytes <= 0 || chunkBytes > partBytes) throw new WorkspaceError('INVALID_OPTIONS');
  return { start: offset, end: offset + length, chunkBytes };
}

export async function* readChunks(blocks: Blocks, file: Committed, options: OpfsReadOptions, check: () => void) {
  const { start, end, chunkBytes } = range(file.byteLength, options);
  const hash = start === 0 && end === file.byteLength ? createArtifactIntegrityAccumulator() : undefined;
  let base = 0;
  for (const [index, part] of file.parts.entries()) {
    if (base >= end) break;
    if (base + part.byteLength > start) {
      check();
      const bytes = await blocks.read(file.id, index, part);
      hash?.update(bytes);
      const limit = Math.min(end - base, part.byteLength);
      for (let offset = Math.max(0, start - base); offset < limit; offset += chunkBytes) {
        check();
        yield bytes.slice(offset, Math.min(offset + chunkBytes, limit));
      }
    }
    base += part.byteLength;
  }
  check();
  if (hash && hash.finish().sha256 !== file.sha256) throw new WorkspaceError('CORRUPT_DATA');
}

export async function readBytes(blocks: Blocks, file: Committed, options: OpfsReadOptions, check: () => void) {
  const { start, end } = range(file.byteLength, options);
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(end - start); }
  catch { throw new WorkspaceError('FILE_TOO_LARGE'); }
  let offset = 0;
  for await (const chunk of readChunks(blocks, file, options, check)) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== bytes.length) throw new WorkspaceError('CORRUPT_DATA');
  return bytes;
}
