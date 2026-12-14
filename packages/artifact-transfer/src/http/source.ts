import { formatSha256Digest } from '@openge/forge-artifact-integrity';
import { ArtifactTransferError, type ArtifactCleanupState, type ArtifactStreamSource } from '../contracts.js';
import type { HttpRangeArtifactSourceOptions } from './contracts.js';
import { readSegment } from './segment.js';

function positive(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new ArtifactTransferError('INVALID_OPTIONS');
  return value;
}

function plan(options: HttpRangeArtifactSourceOptions): HttpRangeArtifactSourceOptions {
  if (typeof options?.request !== 'function') throw new ArtifactTransferError('INVALID_OPTIONS');
  const { byteLength, segmentBytes, maxConcurrentRequests, maxBufferedBytes, segmentSha256, request } = options;
  if (!Number.isSafeInteger(byteLength) || byteLength < 0
    || positive(maxBufferedBytes) < Math.min(byteLength, positive(segmentBytes))) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  const base = { byteLength, segmentBytes, maxConcurrentRequests: positive(maxConcurrentRequests), maxBufferedBytes, request };
  if (segmentSha256 === undefined) return base;
  if (!Array.isArray(segmentSha256) || segmentSha256.length !== Math.ceil(byteLength / segmentBytes)) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  const digests = [...segmentSha256];
  try { for (const digest of digests) formatSha256Digest(digest); }
  catch { throw new ArtifactTransferError('INVALID_OPTIONS'); }
  return { ...base, segmentSha256: digests };
}

export function createHttpRangeArtifactSource(options: HttpRangeArtifactSourceOptions): ArtifactStreamSource {
  const input = plan(options);
  const { byteLength, segmentBytes, maxConcurrentRequests, maxBufferedBytes } = input;
  return {
    async *open(signal, readBudget) {
      const stop = new AbortController();
      const operation = AbortSignal.any([signal, stop.signal]);
      const pending = new Map<number, Promise<Uint8Array | undefined>>();
      let cleanup: ArtifactCleanupState = 'complete';
      let next = 0, offset = 0, reserved = 0;
      function check() {
        if (signal.aborted) throw new ArtifactTransferError('OPERATION_ABORTED');
        if (stop.signal.aborted) throw new ArtifactTransferError('SOURCE_FAILED');
      }
      function fail(error: unknown) {
        if (error instanceof ArtifactTransferError && error.cleanup !== 'complete' && cleanup !== 'failed') {
          cleanup = error.cleanup;
        }
        stop.abort();
        return undefined;
      }
      async function drain() {
        if (!pending.size) return;
        stop.abort();
        await Promise.all(pending.values());
        if (cleanup !== 'complete') {
          throw new ArtifactTransferError(signal.aborted ? 'OPERATION_ABORTED' : 'SOURCE_FAILED', 'not-started', cleanup);
        }
      }
      check();
      positive(readBudget?.maxChunkBytes ?? segmentBytes);
      try {
        for (let current = 0; offset < byteLength || pending.size; current++) {
          // 请求中、已就绪和正在交付的分片一起占用窗口，末片仅预留实际长度。
          while (offset < byteLength && pending.size < maxConcurrentRequests) {
            check();
            const length = Math.min(segmentBytes, byteLength - offset);
            if (length > maxBufferedBytes - reserved) break;
            pending.set(next, readSegment(input, next, offset, length, operation).catch(fail));
            next++;
            offset += length;
            reserved += length;
          }
          const bytes = await pending.get(current);
          check();
          if (!bytes) throw new ArtifactTransferError('SOURCE_FAILED');
          for (let start = 0; start < bytes.byteLength;) {
            const size = positive(readBudget?.maxChunkBytes ?? segmentBytes);
            const end = start + Math.min(size, bytes.byteLength - start);
            yield bytes.subarray(start, end);
            check();
            start = end;
          }
          pending.delete(current);
          reserved -= bytes.byteLength;
        }
      } finally {
        await drain();
      }
    },
  };
}
