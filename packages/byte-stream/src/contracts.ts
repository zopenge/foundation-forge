export type ByteReadResult = { readonly done: true } | { readonly done: false; readonly value: Uint8Array };

export interface ByteReader {
  read(): ByteReadResult | PromiseLike<ByteReadResult>;
  cancel?: ((reason?: unknown) => 'source_closed' | 'iterator_terminated' | undefined |
    PromiseLike<'source_closed' | 'iterator_terminated' | undefined>) | undefined;
  release?(): void;
}

export type ByteSource = () => ByteReader;
export type ByteChunkConsumer = (chunk: Uint8Array) => undefined;

export interface ByteReadOptions {
  readonly maxBytes: number;
  readonly expectedBytes?: number;
  readonly signal?: AbortSignal;
}

export type ByteCloseStatus =
  | { readonly status: 'eof' | 'source_closed' | 'iterator_terminated' }
  | { readonly status: 'unverified'; readonly reason: 'unsupported' | 'unconfirmed' | 'timeout' }
  | { readonly status: 'unverified'; readonly reason: 'failed'; readonly cause: unknown };

export type ByteReleaseStatus =
  | { readonly status: 'released' | 'not_applicable' }
  | { readonly status: 'failed'; readonly cause: unknown };

export interface ByteCleanup {
  readonly cancelRequested: boolean;
  readonly close: ByteCloseStatus;
  readonly release: ByteReleaseStatus;
}

export type ByteStreamErrorCode =
  | 'INVALID_OPTIONS' | 'LIMIT_EXCEEDED' | 'LENGTH_SHORT' | 'LENGTH_LONG' | 'ABORTED'
  | 'READ_FAILED' | 'CONSUME_FAILED' | 'RELEASE_FAILED';

export class ByteStreamError extends Error {
  constructor(readonly code: ByteStreamErrorCode, cause?: unknown, readonly cleanup?: ByteCleanup) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = 'ByteStreamError';
  }
}
