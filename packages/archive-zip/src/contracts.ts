import {
  archiveSafetyDefaultLimits, type ArchiveInspectionSummary, type ArchivePathCaseSensitivity, type ArchiveSafetyLimits,
} from '@openge/forge-archive-safety';

export type ZipArchiveCompression = 'deflate' | 'store';

export type ZipArchiveSourceEntry =
  | { readonly bytes: Uint8Array; readonly compression?: ZipArchiveCompression; readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'directory'; readonly path: string };

export type DecodedZipArchiveEntry =
  | { readonly bytes: Uint8Array<ArrayBuffer>; readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'directory'; readonly path: string };

export interface EncodeZipArchiveOptions {
  readonly compression: ZipArchiveCompression;
  readonly limits?: Partial<ZipArchiveLimits>;
  readonly pathCaseSensitivity?: ArchivePathCaseSensitivity;
}

export interface DecodedZipArchive {
  readonly entries: readonly DecodedZipArchiveEntry[];
}

export interface ZipArchiveLimits extends ArchiveSafetyLimits {
  readonly maxArchiveBytes: number;
}

export interface ZipArchiveReadOptions {
  readonly limits?: Partial<ZipArchiveLimits>;
  readonly pathCaseSensitivity?: ArchivePathCaseSensitivity;
  readonly validateEntries?: (entries: readonly ZipArchiveEntryMetadata[]) => void;
}

export interface ZipArchiveEntryMetadata {
  readonly compressedBytes: number;
  readonly compression: ZipArchiveCompression;
  readonly crc32: number;
  readonly kind: 'directory' | 'file';
  readonly path: string;
  readonly uncompressedBytes: number;
}

export interface ZipArchiveInspection {
  readonly entries: readonly ZipArchiveEntryMetadata[];
  readonly summary: ArchiveInspectionSummary;
}

export const zipArchiveDefaultLimits: ZipArchiveLimits = Object.freeze({
  ...archiveSafetyDefaultLimits,
  maxArchiveBytes: 268_435_456,
});

export const zipArchiveErrorCodes = {
  archiveTooLarge: 'ARCHIVE_TOO_LARGE',
  crcMismatch: 'CRC_MISMATCH',
  decompressionFailed: 'DECOMPRESSION_FAILED',
  duplicateEntry: 'DUPLICATE_ENTRY',
  expandedSizeMismatch: 'EXPANDED_SIZE_MISMATCH',
  invalidEntry: 'INVALID_ENTRY',
  invalidLimits: 'INVALID_LIMITS',
  invalidZip: 'INVALID_ZIP',
  unsafeArchive: 'UNSAFE_ARCHIVE',
  unsupportedZipFeature: 'UNSUPPORTED_ZIP_FEATURE',
} as const;

export type ZipArchiveErrorCode = typeof zipArchiveErrorCodes[keyof typeof zipArchiveErrorCodes];
