import {
  archiveSafetyDefaultLimits,
  archiveSafetyErrorCodes,
  type ArchiveEntry,
  type ArchiveInspectionSummary,
  type ArchivePathCaseSensitivity,
  type ArchiveSafetyLimits,
} from './contracts.js';
import { validateArchiveEntryPath } from './entry-path.js';
import { ArchiveSafetyError } from './errors.js';
import { rejectArchivePathConflicts } from './path-conflicts.js';

export const inspectArchiveEntries = (
  entries: readonly ArchiveEntry[],
  configuredLimits: Readonly<Partial<ArchiveSafetyLimits>> = {},
  pathCaseSensitivity: ArchivePathCaseSensitivity = 'case-sensitive',
): ArchiveInspectionSummary => {
  const limits = readLimits(configuredLimits);
  let directoryCount = 0;
  let expandedBytes = 0;
  let fileCount = 0;

  if (entries.length > limits.maxEntries) {
    throw new ArchiveSafetyError(archiveSafetyErrorCodes.entryLimitExceeded, {
      maxEntries: limits.maxEntries,
    });
  }
  for (const entry of entries) {
    validateArchiveEntryPath(entry.path);
    if (entry.kind === 'directory') {
      if (entry.uncompressedBytes !== undefined && entry.uncompressedBytes !== 0) {
        throw new ArchiveSafetyError(archiveSafetyErrorCodes.invalidEntrySize, {
          path: entry.path,
          uncompressedBytes: entry.uncompressedBytes,
        });
      }
      directoryCount += 1;
      continue;
    }
    if (entry.kind !== 'file') {
      throw new ArchiveSafetyError(archiveSafetyErrorCodes.unsupportedEntryKind, {
        kind: entry.kind,
        path: entry.path,
      });
    }
    if (entry.path.endsWith('/')) {
      throw new ArchiveSafetyError(archiveSafetyErrorCodes.invalidEntryPath, { path: entry.path });
    }
    const size = entry.uncompressedBytes;
    if (size === undefined || !Number.isSafeInteger(size) || size < 0) {
      throw new ArchiveSafetyError(archiveSafetyErrorCodes.invalidEntrySize, {
        path: entry.path,
        uncompressedBytes: size,
      });
    }
    if (size > limits.maxEntryBytes) {
      throw new ArchiveSafetyError(archiveSafetyErrorCodes.entrySizeLimitExceeded, {
        maxEntryBytes: limits.maxEntryBytes,
        path: entry.path,
      });
    }
    if (size > limits.maxExpandedBytes - expandedBytes) {
      throw new ArchiveSafetyError(archiveSafetyErrorCodes.expandedSizeLimitExceeded, {
        maxExpandedBytes: limits.maxExpandedBytes,
        path: entry.path,
      });
    }
    expandedBytes += size;
    fileCount += 1;
  }
  rejectArchivePathConflicts(entries, pathCaseSensitivity === 'case-sensitive');

  return {
    directoryCount,
    entryCount: entries.length,
    expandedBytes,
    fileCount,
  };
};

const readLimits = (
  configured: Readonly<Partial<ArchiveSafetyLimits>>,
): ArchiveSafetyLimits => {
  const limits = {
    maxEntryBytes: configured.maxEntryBytes ?? archiveSafetyDefaultLimits.maxEntryBytes,
    maxEntries: configured.maxEntries ?? archiveSafetyDefaultLimits.maxEntries,
    maxExpandedBytes: configured.maxExpandedBytes ?? archiveSafetyDefaultLimits.maxExpandedBytes,
  };
  if (
    !Number.isSafeInteger(limits.maxEntries)
    || limits.maxEntries <= 0
    || !Number.isSafeInteger(limits.maxEntryBytes)
    || limits.maxEntryBytes <= 0
    || !Number.isSafeInteger(limits.maxExpandedBytes)
    || limits.maxExpandedBytes <= 0
  ) {
    throw new ArchiveSafetyError(archiveSafetyErrorCodes.invalidLimits, limits);
  }
  return limits;
};
