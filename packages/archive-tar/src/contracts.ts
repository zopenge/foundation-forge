import {
  archiveSafetyDefaultLimits, type ArchiveInspectionSummary, type ArchivePathCaseSensitivity, type ArchiveSafetyLimits,
} from '@openge/forge-archive-safety';

export interface TarArchiveLimits extends ArchiveSafetyLimits {
  readonly maxArchiveBytes: number;
  readonly maxTarBytes: number;
  readonly maxMetadataBytes: number;
  readonly maxRetainedBytes: number;
}

export const tarArchiveDefaultLimits: TarArchiveLimits = Object.freeze({
  ...archiveSafetyDefaultLimits,
  maxArchiveBytes: 256 * 1024 ** 2,
  maxTarBytes: 1024 ** 3,
  maxMetadataBytes: 1024 ** 2,
  maxRetainedBytes: 8 * 1024 ** 2,
});

export interface TarArchiveReadOptions {
  readonly format: 'tar' | 'tgz';
  readonly limits?: Partial<TarArchiveLimits>;
  readonly readFiles?: readonly string[];
  readonly pathCaseSensitivity?: ArchivePathCaseSensitivity;
  readonly signal?: AbortSignal;
}

export type TarArchiveEntry =
  | { readonly kind: 'directory'; readonly path: string }
  | {
    readonly kind: 'file';
    readonly path: string;
    readonly uncompressedBytes: number;
    readonly sha256: string;
    readonly bytes?: Uint8Array<ArrayBuffer>;
  };

export interface TarArchiveInspection {
  readonly entries: readonly TarArchiveEntry[];
  readonly summary: ArchiveInspectionSummary;
  readonly tarBytes: number;
}

export type TarArchiveErrorCode =
  | 'INVALID_OPTIONS' | 'INVALID_TAR' | 'INVALID_GZIP' | 'UNSUPPORTED_ENTRY'
  | 'UNSAFE_ARCHIVE' | 'LIMIT_EXCEEDED' | 'MEMBER_NOT_FOUND' | 'ABORTED';

export class TarArchiveError extends Error {
  constructor(readonly code: TarArchiveErrorCode, cause?: unknown) {
    super(code, { cause });
    this.name = 'TarArchiveError';
  }
}
