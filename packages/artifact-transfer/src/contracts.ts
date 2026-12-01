import type { ArtifactIntegrity } from '@openge/forge-artifact-integrity';

export interface ArtifactTransferLimits {
  readonly maxFiles: number;
  readonly maxConcurrentFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly maxChunkBytes: number;
  readonly timeoutMilliseconds: number;
  readonly closeTimeoutMilliseconds: number;
}

export interface ArtifactTransferSession {
  readonly limits: Readonly<ArtifactTransferLimits>;
}

export interface ArtifactStreamSource {
  open(signal: AbortSignal, readBudget?: Readonly<{ maxChunkBytes: number }>): AsyncIterable<Uint8Array>;
}

export interface ArtifactStreamSink {
  write(bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  commit(integrity: ArtifactIntegrity, signal: AbortSignal): Promise<void>;
  abort(closeSignal: AbortSignal): Promise<void>;
}

export interface ArtifactTransferOptions {
  readonly session: ArtifactTransferSession;
  readonly source: ArtifactStreamSource;
  readonly sink: ArtifactStreamSink;
  readonly expected?: ArtifactIntegrity;
  readonly signal?: AbortSignal;
}

export interface ArtifactVerificationOptions extends Omit<ArtifactTransferOptions, 'sink' | 'expected'> {
  readonly expected: ArtifactIntegrity;
}

export interface ArtifactTransferReceipt extends ArtifactIntegrity {
  readonly status: 'committed';
}

export type ArtifactCommitState = 'not-started' | 'unknown' | 'committed';
export type ArtifactCleanupState = 'complete' | 'failed' | 'unknown';
export type ArtifactTransferErrorCode =
  | 'INVALID_OPTIONS' | 'INVALID_BYTES' | 'INTEGRITY_MISMATCH'
  | 'FILE_COUNT_LIMIT' | 'CONCURRENCY_LIMIT' | 'FILE_BYTE_LIMIT' | 'TOTAL_BYTE_LIMIT' | 'CHUNK_BYTE_LIMIT'
  | 'OPERATION_ABORTED' | 'OPERATION_TIMEOUT' | 'SOURCE_FAILED' | 'WRITE_FAILED' | 'COMMIT_UNKNOWN';

export class ArtifactTransferError extends Error {
  constructor(
    readonly code: ArtifactTransferErrorCode,
    readonly commit: ArtifactCommitState = 'not-started',
    readonly cleanup: ArtifactCleanupState = 'complete',
  ) {
    super(code);
    this.name = 'ArtifactTransferError';
  }
}
