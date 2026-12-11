export type ArchiveEntryKind = 'directory' | 'file' | 'hard-link' | 'other' | 'symbolic-link';
export type ArchivePathCaseSensitivity = 'case-sensitive' | 'case-insensitive';

export interface ArchiveEntry {
  readonly kind: ArchiveEntryKind;
  readonly path: string;
  readonly uncompressedBytes?: number;
}

export interface ArchiveSafetyLimits {
  readonly maxEntryBytes: number;
  readonly maxEntries: number;
  readonly maxExpandedBytes: number;
}

export interface ArchiveInspectionSummary {
  readonly directoryCount: number;
  readonly entryCount: number;
  readonly expandedBytes: number;
  readonly fileCount: number;
}

export const archiveSafetyDefaultLimits: ArchiveSafetyLimits = Object.freeze({
  maxEntryBytes: 1_073_741_824,
  maxEntries: 10_000,
  maxExpandedBytes: 1_073_741_824,
});

export const archiveSafetyErrorCodes = {
  entryLimitExceeded: 'ENTRY_LIMIT_EXCEEDED',
  entryPathConflict: 'ENTRY_PATH_CONFLICT',
  entrySizeLimitExceeded: 'ENTRY_SIZE_LIMIT_EXCEEDED',
  expandedSizeLimitExceeded: 'EXPANDED_SIZE_LIMIT_EXCEEDED',
  invalidEntryPath: 'INVALID_ENTRY_PATH',
  invalidEntrySize: 'INVALID_ENTRY_SIZE',
  invalidLimits: 'INVALID_LIMITS',
  unsupportedEntryKind: 'UNSUPPORTED_ENTRY_KIND',
} as const;

export type ArchiveSafetyErrorCode = typeof archiveSafetyErrorCodes[
  keyof typeof archiveSafetyErrorCodes
];
