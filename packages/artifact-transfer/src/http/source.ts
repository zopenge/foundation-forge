import { formatSha256Digest } from '@openge/forge-artifact-integrity';
import { ArtifactTransferError, type ArtifactCleanupState, type ArtifactStreamSource } from '../contracts.js';
import type { HttpRangeArtifactSourceOptions, HttpRangePlan } from './contracts.js';
import { checkExpectedETag, planHttpRange } from './range.js';
import { readSegment } from './segment.js';

function positive(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new ArtifactTransferError('INVALID_OPTIONS');
  return value;
}

function plan(options: HttpRangeArtifactSourceOptions): HttpRangeArtifactSourceOptions & { first: HttpRangePlan | undefined } {
  if (typeof options?.request !== 'function') throw new ArtifactTransferError('INVALID_OPTIONS');
  const { byteLength, startOffset = 0, segmentBytes, maxConcurrentRequests, maxBufferedBytes, expectedETag, segmentSha256, request } = options;
  const first = planHttpRange({ byteLength, startOffset, segmentBytes });
  checkExpectedETag(expectedETag);
  if (positive(maxBufferedBytes) < (first?.length ?? 0)) throw new ArtifactTransferError('INVALID_OPTIONS');
  const base = { byteLength, startOffset, segmentBytes, first, maxConcurrentRequests: positive(maxConcurrentRequests),
    maxBufferedBytes, request, ...(expectedETag === undefined ? {} : { expectedETag }) };
  if (segmentSha256 === undefined) return base;
  if (!Array.isArray(segmentSha256) || segmentSha256.length !== Math.ceil((byteLength - startOffset) / segmentBytes)) {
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
      let next = 0, reserved = 0;
      let range = input.first;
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
        for (let current = 0; range || pending.size; current++) {
          // 请求中、已就绪和正在交付的分片一起占用窗口，末片仅预留实际长度。
          while (range && pending.size < maxConcurrentRequests) {
            check();
            if (range.length > maxBufferedBytes - reserved) break;
            pending.set(next, readSegment(input, next, range, operation).catch(fail));
            next++;
            reserved += range.length;
            range = planHttpRange({ byteLength, startOffset: range.end + 1, segmentBytes });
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
