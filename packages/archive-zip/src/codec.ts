import {
  ArchiveSafetyError,
  inspectArchiveEntries,
  type ArchiveInspectionSummary,
  type ArchivePathCaseSensitivity,
} from '@openge/forge-archive-safety';
import { zipSync, type Zippable } from 'fflate';

import { parseZipCentralDirectory, type ParsedZipArchiveEntry } from './central-directory.js';
import {
  zipArchiveDefaultLimits,
  zipArchiveErrorCodes,
  type DecodedZipArchive,
  type DecodedZipArchiveEntry,
  type EncodeZipArchiveOptions,
  type ZipArchiveEntryMetadata,
  type ZipArchiveInspection,
  type ZipArchiveLimits,
  type ZipArchiveReadOptions,
  type ZipArchiveSourceEntry,
} from './contracts.js';
import { ZipArchiveError } from './errors.js';
import { decodePayload, decodePayloadAsync, makeYield } from './entry-payload.js';

export function encodeZipArchive(
  entries: readonly ZipArchiveSourceEntry[],
  options: EncodeZipArchiveOptions,
): Uint8Array<ArrayBuffer> {
  const limits = resolveLimits(options.limits);
  if (entries.length > Math.min(limits.maxEntries, 0xfffe)) {
    throw new ZipArchiveError(zipArchiveErrorCodes.unsafeArchive, { safetyCode: 'ENTRY_LIMIT_EXCEEDED' });
  }
  const seen = new Set<string>();
  const zippable: Zippable = Object.create(null);
  const encoder = new TextEncoder();
  let minimumArchiveBytes = 22;
  for (const entry of [...entries].toSorted((left, right) => comparePaths(left.path, right.path))) {
    if (seen.has(entry.path)) {
      throw new ZipArchiveError(zipArchiveErrorCodes.duplicateEntry, { path: entry.path });
    }
    seen.add(entry.path);
    // fflate 0.8.3 不会将此键保留为普通的 ZIP 成员。
    if (entry.path === '__proto__' || (entry.kind === 'directory') !== entry.path.endsWith('/')) {
      throw new ZipArchiveError(zipArchiveErrorCodes.invalidEntry, { path: entry.path });
    }
    const nameBytes = encoder.encode(entry.path).length;
    const bytes = entry.kind === 'file' ? entry.bytes : new Uint8Array();
    const compression = entry.kind === 'file' ? entry.compression ?? options.compression : 'store';
    if (nameBytes > 0xffff || bytes.length >= 0xffffffff || (compression !== 'store' && compression !== 'deflate')) {
      throw new ZipArchiveError(zipArchiveErrorCodes.invalidEntry, { path: entry.path });
    }
    minimumArchiveBytes += 76 + 2 * nameBytes + (compression === 'store' ? bytes.length : 0);
    zippable[entry.path] = [bytes, { level: compression === 'store' ? 0 : 6 }];
  }
  inspectSafety(entries.map((entry) => ({
    kind: entry.kind,
    path: entry.path,
    uncompressedBytes: entry.kind === 'file' ? entry.bytes.length : 0,
  })), limits, options.pathCaseSensitivity);
  assertArchiveSize(minimumArchiveBytes, limits);
  let archive: Uint8Array<ArrayBuffer>;
  try {
    archive = zipSync(zippable, {
      mtime: new Date(1980, 0, 1),
    });
  } catch (error) {
    throw new ZipArchiveError(zipArchiveErrorCodes.invalidEntry, {}, error);
  }
  assertArchiveSize(archive.length, limits);
  return archive;
}

export function inspectZipArchive(
  archive: Uint8Array,
  options: ZipArchiveReadOptions = {},
): ZipArchiveInspection {
  const inspection = inspectInternal(archive, options);
  return { entries: inspection.entries, summary: inspection.summary };
}

export function decodeZipArchive(
  archive: Uint8Array,
  options: ZipArchiveReadOptions = {},
): DecodedZipArchive {
  const { limits, parsedEntries } = inspectInternal(archive, options);
  let remaining = limits.maxExpandedBytes;
  const entries: DecodedZipArchiveEntry[] = [];
  for (const entry of parsedEntries) {
    const source = archive.subarray(entry.dataOffset, entry.dataOffset + entry.compressedBytes);
    const bytes = decodePayload(source, entry, Math.min(remaining, limits.maxEntryBytes));
    remaining -= bytes.length;
    entries.push(decodedEntry(entry, bytes));
  }
  return { entries };
}

export async function decodeZipArchiveAsync(
  archive: Uint8Array,
  options: ZipArchiveReadOptions = {},
): Promise<DecodedZipArchive> {
  const { limits, parsedEntries } = inspectInternal(archive, options);
  const yieldIfNeeded = makeYield();
  let remaining = limits.maxExpandedBytes;
  const entries: DecodedZipArchiveEntry[] = [];
  for (const entry of parsedEntries) {
    const source = archive.subarray(entry.dataOffset, entry.dataOffset + entry.compressedBytes);
    const bytes = await decodePayloadAsync(source, entry, Math.min(remaining, limits.maxEntryBytes), yieldIfNeeded);
    remaining -= bytes.length;
    entries.push(decodedEntry(entry, bytes));
  }
  return { entries };
}

function decodedEntry(entry: ParsedZipArchiveEntry, bytes: Uint8Array<ArrayBuffer>): DecodedZipArchiveEntry {
  return entry.kind === 'directory' ? { kind: 'directory', path: entry.path } : { bytes, kind: 'file', path: entry.path };
}

interface InternalInspection extends ZipArchiveInspection {
  readonly limits: ZipArchiveLimits;
  readonly parsedEntries: readonly ParsedZipArchiveEntry[];
}

function inspectInternal(
  archive: Uint8Array,
  options: ZipArchiveReadOptions,
): InternalInspection {
  const limits = resolveLimits(options.limits);
  assertArchiveSize(archive.length, limits);
  const parsedEntries = parseZipCentralDirectory(archive, limits.maxEntries);
  const summary = inspectSafety(parsedEntries.map((entry) => ({
    kind: entry.kind,
    path: entry.path,
    uncompressedBytes: entry.uncompressedBytes,
  })), limits, options.pathCaseSensitivity);
  const entries: readonly ZipArchiveEntryMetadata[] = Object.freeze(parsedEntries.map((entry) => {
    if (entry.kind !== 'directory' && entry.kind !== 'file') {
      throw new ZipArchiveError(zipArchiveErrorCodes.unsafeArchive, { path: entry.path });
    }
    return Object.freeze({
      compressedBytes: entry.compressedBytes,
      compression: entry.compression,
      crc32: entry.crc32,
      kind: entry.kind,
      path: entry.path,
      uncompressedBytes: entry.uncompressedBytes,
    });
  }));
  options.validateEntries?.(entries);
  return { entries, limits, parsedEntries, summary };
}

function inspectSafety(
  entries: Parameters<typeof inspectArchiveEntries>[0],
  limits: ZipArchiveLimits,
  pathCaseSensitivity?: ArchivePathCaseSensitivity,
): ArchiveInspectionSummary {
  try {
    return inspectArchiveEntries(entries, limits, pathCaseSensitivity);
  } catch (error) {
    if (error instanceof ArchiveSafetyError) {
      throw new ZipArchiveError(zipArchiveErrorCodes.unsafeArchive, { ...error.details, safetyCode: error.code }, error);
    }
    throw error;
  }
}

function resolveLimits(overrides: Partial<ZipArchiveLimits> | undefined): ZipArchiveLimits {
  const limits = { ...zipArchiveDefaultLimits, ...overrides };
  if (
    !Number.isSafeInteger(limits.maxArchiveBytes)
    || limits.maxArchiveBytes <= 0
    || !Number.isSafeInteger(limits.maxEntryBytes)
    || limits.maxEntryBytes <= 0
    || !Number.isSafeInteger(limits.maxEntries)
    || limits.maxEntries <= 0
    || !Number.isSafeInteger(limits.maxExpandedBytes)
    || limits.maxExpandedBytes <= 0
  ) {
    throw new ZipArchiveError(zipArchiveErrorCodes.invalidLimits);
  }
  return limits;
}

function assertArchiveSize(length: number, limits: ZipArchiveLimits): void {
  if (length > Math.min(limits.maxArchiveBytes, 0xfffffffe)) {
    throw new ZipArchiveError(zipArchiveErrorCodes.archiveTooLarge, {
      actualBytes: length,
      maxArchiveBytes: limits.maxArchiveBytes,
    });
  }
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
