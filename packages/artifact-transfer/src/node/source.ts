import { constants as buffers } from 'node:buffer';
import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveExistingPathWithinRoot } from '@openge/forge-path-safety/node';
import { ArtifactTransferError, type ArtifactStreamSource } from '../contracts.js';
import { artifactLocation, type NodeArtifactLocation } from './location.js';

export interface NodeArtifactSourceOptions extends NodeArtifactLocation {
  readonly chunkBytes: number;
}

async function closeSource(handle: FileHandle): Promise<void> {
  try { await handle.close(); }
  catch { throw new ArtifactTransferError('SOURCE_FAILED', 'not-started', 'failed'); }
}

async function locate(root: string, path: string) {
  const target = await resolveExistingPathWithinRoot(root, path);
  let current = root;
  let metadata = await lstat(current, { bigint: true });
  for (const segment of path.split('/')) {
    if (!metadata.isDirectory()) throw new ArtifactTransferError('SOURCE_FAILED');
    current = join(current, segment);
    metadata = await lstat(current, { bigint: true });
  }
  if (!metadata.isFile()) throw new ArtifactTransferError('SOURCE_FAILED');
  return { target, metadata };
}

export function createNodeArtifactSource(options: NodeArtifactSourceOptions): ArtifactStreamSource {
  const { rootDirectory, path } = artifactLocation(options);
  const { chunkBytes } = options;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > buffers.MAX_LENGTH) throw new ArtifactTransferError('INVALID_OPTIONS');
  return {
    async *open(signal, readBudget) {
      if (signal.aborted) throw new ArtifactTransferError('OPERATION_ABORTED');
      try {
        const { target, metadata } = await locate(rootDirectory, path);
        const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const actual = await handle.stat({ bigint: true });
          if (!actual.isFile() || actual.dev !== metadata.dev || actual.ino !== metadata.ino) throw new ArtifactTransferError('SOURCE_FAILED');
          for (;;) {
            signal.throwIfAborted();
            const readSize = Math.min(chunkBytes, readBudget?.maxChunkBytes ?? chunkBytes);
            if (!Number.isSafeInteger(readSize) || readSize < 1) throw new ArtifactTransferError('INVALID_OPTIONS');
            const chunk = new Uint8Array(readSize);
            const { bytesRead } = await handle.read(chunk, 0, readSize, null);
            signal.throwIfAborted();
            if (!bytesRead) return;
            yield chunk.subarray(0, bytesRead);
          }
        } finally {
          await closeSource(handle);
        }
      } catch (error) {
        if (error instanceof ArtifactTransferError) throw error;
        throw new ArtifactTransferError(signal.aborted ? 'OPERATION_ABORTED' : 'SOURCE_FAILED');
      }
    },
  };
}
