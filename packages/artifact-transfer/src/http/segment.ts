import { asArtifactByteView, createArtifactIntegrityAccumulator } from '@openge/forge-artifact-integrity/stream';
import {
  ByteStreamError, closeByteSource, collectBytes, type ByteCleanup, type ByteSource,
} from '@openge/forge-byte-stream';
import { ArtifactTransferError } from '../contracts.js';
import type { HttpRangeArtifactSourceOptions } from './contracts.js';

function readFailure(cleanup: ByteCleanup | undefined) {
  if (!cleanup || cleanup.release.status === 'failed'
    || (cleanup.close.status === 'unverified' && cleanup.close.reason === 'failed')) {
    return new ArtifactTransferError('SOURCE_FAILED', 'not-started', 'failed');
  }
  return new ArtifactTransferError('SOURCE_FAILED', 'not-started', cleanup.close.status === 'unverified' ? 'unknown' : 'complete');
}

function byteSource(body: ReadableStream<Uint8Array>): ByteSource {
  return () => {
    const reader = body.getReader();
    const closed = reader.closed.then(() => undefined, (cause: unknown) => ({ cause }));
    return {
      async read() {
        const result = await reader.read();
        return result.done ? { done: true } : { done: false, value: asArtifactByteView(result.value) };
      },
      async cancel(reason): Promise<'source_closed'> {
        try { await reader.cancel(reason); }
        catch (error) {
          // 中断后已进入 errored 状态的流会再次拒绝 cancel。只有 closed 确认同一错误才算已终止。
          const failure = await closed;
          if (!failure || !Object.is(failure.cause, error)) throw error;
        }
        return 'source_closed';
      },
      release() { reader.releaseLock(); },
    };
  };
}

export async function readSegment(
  options: HttpRangeArtifactSourceOptions, index: number, start: number, length: number, signal: AbortSignal,
): Promise<Uint8Array> {
  const interval = `${start}-${start + length - 1}`;
  const response = await options.request({ index, range: `bytes=${interval}`, signal });
  if (!response.body) throw new ArtifactTransferError('SOURCE_FAILED');
  const source = byteSource(response.body);
  const declared = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (signal.aborted || response.status !== 206 || response.bodyUsed
    || response.headers.get('content-range')?.toLowerCase() !== `bytes ${interval}/${options.byteLength}`
    || (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) !== length))
    || (encoding !== null && encoding.toLowerCase() !== 'identity')) {
    throw readFailure(await closeByteSource(source));
  }
  let bytes: Uint8Array;
  try {
    bytes = await collectBytes(source, { maxBytes: length, expectedBytes: length, signal });
  } catch (error) {
    throw readFailure(error instanceof ByteStreamError ? error.cleanup : undefined);
  }
  const sha256 = options.segmentSha256?.[index];
  if (sha256 !== undefined) {
    const hash = createArtifactIntegrityAccumulator({ byteLength: length, sha256 });
    hash.update(bytes);
    hash.finish();
  }
  return bytes;
}
