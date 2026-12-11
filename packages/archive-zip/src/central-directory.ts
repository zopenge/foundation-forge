import { zipArchiveErrorCodes, type ZipArchiveEntryMetadata } from './contracts.js';
import { ZipArchiveError } from './errors.js';

const centralDirectoryHeaderSignature = 0x02014b50;
const dataDescriptorSignature = 0x08074b50;
const endOfCentralDirectorySignature = 0x06054b50;
const localFileHeaderSignature = 0x04034b50;
const maximumCommentBytes = 0xffff;
const minimumEndRecordBytes = 22;
const utf8Flag = 0x0800;
const dataDescriptorFlag = 0x0008;

export interface ParsedZipArchiveEntry extends Omit<ZipArchiveEntryMetadata, 'kind'> {
  readonly dataOffset: number;
  readonly dataEnd: number;
  readonly localOffset: number;
  readonly kind: ZipArchiveEntryMetadata['kind'] | 'other' | 'symbolic-link';
}

export function parseZipCentralDirectory(archive: Uint8Array, maxEntries: number): readonly ParsedZipArchiveEntry[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const endOffset = findEndRecord(view);
  const diskNumber = readUint16(view, endOffset + 4);
  const centralDisk = readUint16(view, endOffset + 6);
  const diskEntries = readUint16(view, endOffset + 8);
  const entryCount = readUint16(view, endOffset + 10);
  const centralSize = readUint32(view, endOffset + 12);
  const centralOffset = readUint32(view, endOffset + 16);
  const commentLength = readUint16(view, endOffset + 20);
  if (endOffset + minimumEndRecordBytes + commentLength !== archive.length) {
    throw invalidZip();
  }
  if (diskNumber !== 0 || centralDisk !== 0 || diskEntries !== entryCount) {
    throw unsupportedFeature();
  }
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw unsupportedFeature();
  }
  if (centralOffset + centralSize !== endOffset) {
    throw invalidZip();
  }
  if (entryCount > maxEntries) {
    throw new ZipArchiveError(zipArchiveErrorCodes.unsafeArchive, { safetyCode: 'ENTRY_LIMIT_EXCEEDED' });
  }

  const entries: ParsedZipArchiveEntry[] = [];
  const paths = new Set<string>();
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > endOffset || readUint32(view, offset) !== centralDirectoryHeaderSignature) {
      throw invalidZip();
    }
    const flags = readUint16(view, offset + 8);
    const method = readUint16(view, offset + 10);
    const crc32 = readUint32(view, offset + 16);
    const compressedBytes = readUint32(view, offset + 20);
    const uncompressedBytes = readUint32(view, offset + 24);
    const nameLength = readUint16(view, offset + 28);
    const extraLength = readUint16(view, offset + 30);
    const entryCommentLength = readUint16(view, offset + 32);
    const startDisk = readUint16(view, offset + 34);
    const externalAttributes = readUint32(view, offset + 38);
    const localOffset = readUint32(view, offset + 42);
    if (
      compressedBytes === 0xffffffff
      || uncompressedBytes === 0xffffffff
      || localOffset === 0xffffffff
      || startDisk !== 0
    ) {
      throw unsupportedFeature();
    }
    if ((method !== 0 && method !== 8) || (flags & ~(utf8Flag | dataDescriptorFlag | (method === 8 ? 6 : 0))) !== 0) {
      throw unsupportedFeature();
    }
    if ((method === 0 && compressedBytes !== uncompressedBytes) || (method === 8 && compressedBytes === 0)) {
      throw invalidZip();
    }
    const entryEnd = offset + 46 + nameLength + extraLength + entryCommentLength;
    if (entryEnd > endOffset) {
      throw invalidZip();
    }
    const nameBytes = archive.subarray(offset + 46, offset + 46 + nameLength);
    checkExtraFields(view, offset + 46 + nameLength, extraLength);
    if ((flags & utf8Flag) === 0 && nameBytes.some((byte) => byte > 0x7f)) {
      throw unsupportedFeature();
    }
    const path = decodeName(nameBytes);
    if (path.length === 0) {
      throw invalidZip();
    }
    if (paths.has(path)) {
      throw new ZipArchiveError(zipArchiveErrorCodes.duplicateEntry, { path });
    }
    paths.add(path);
    const kind = readEntryKind(externalAttributes, path);
    const { dataOffset, dataEnd } = readLocalSpan(archive, view, centralOffset, {
      compressedBytes, crc32, flags, localOffset, method, nameBytes, uncompressedBytes,
    });
    entries.push({
      compressedBytes,
      compression: method === 0 ? 'store' : 'deflate',
      crc32,
      dataEnd,
      dataOffset,
      kind,
      localOffset,
      path,
      uncompressedBytes,
    });
    offset = entryEnd;
  }
  if (offset !== endOffset) {
    throw invalidZip();
  }
  let boundary = 0;
  for (const entry of entries.toSorted((left, right) => left.localOffset - right.localOffset)) {
    if (entry.localOffset !== boundary) throw invalidZip();
    boundary = entry.dataEnd;
  }
  if (boundary !== centralOffset) throw invalidZip();
  return entries.toSorted((left, right) => comparePaths(left.path, right.path));
}

function findEndRecord(view: DataView): number {
  if (view.byteLength < minimumEndRecordBytes) {
    throw invalidZip();
  }
  const minimumOffset = Math.max(0, view.byteLength - minimumEndRecordBytes - maximumCommentBytes);
  for (let offset = view.byteLength - minimumEndRecordBytes; offset >= minimumOffset; offset -= 1) {
    if (readUint32(view, offset) === endOfCentralDirectorySignature
      && offset + minimumEndRecordBytes + readUint16(view, offset + 20) === view.byteLength) {
      return offset;
    }
  }
  throw invalidZip();
}

interface CentralEntryFields {
  readonly compressedBytes: number;
  readonly crc32: number;
  readonly flags: number;
  readonly localOffset: number;
  readonly method: number;
  readonly nameBytes: Uint8Array;
  readonly uncompressedBytes: number;
}

function readLocalSpan(
  archive: Uint8Array,
  view: DataView,
  centralOffset: number,
  entry: CentralEntryFields,
): { dataOffset: number; dataEnd: number } {
  const { compressedBytes, crc32, flags, localOffset, method, nameBytes, uncompressedBytes } = entry;
  if (localOffset + 30 > centralOffset || readUint32(view, localOffset) !== localFileHeaderSignature) {
    throw invalidZip();
  }
  if (readUint16(view, localOffset + 6) !== flags || readUint16(view, localOffset + 8) !== method) {
    throw invalidZip();
  }
  const nameLength = readUint16(view, localOffset + 26);
  const extraLength = readUint16(view, localOffset + 28);
  const dataOffset = localOffset + 30 + nameLength + extraLength;
  const payloadEnd = dataOffset + compressedBytes;
  if (payloadEnd > centralOffset || nameLength !== nameBytes.length
    || nameBytes.some((byte, index) => byte !== archive[localOffset + 30 + index])) throw invalidZip();
  checkExtraFields(view, localOffset + 30 + nameLength, extraLength);
  const descriptor = (flags & dataDescriptorFlag) !== 0;
  for (const [fieldOffset, expected] of [[14, crc32], [18, compressedBytes], [22, uncompressedBytes]] as const) {
    const actual = readUint32(view, localOffset + fieldOffset);
    if (actual !== expected && !(descriptor && actual === 0)) throw invalidZip();
  }
  const dataEnd = descriptor ? readDescriptorEnd(view, payloadEnd, centralOffset, entry) : payloadEnd;
  return { dataOffset, dataEnd };
}

function readDescriptorEnd(view: DataView, from: number, limit: number, entry: CentralEntryFields): number {
  function matches(offset: number): boolean {
    return offset + 12 <= limit && readUint32(view, offset) === entry.crc32
      && readUint32(view, offset + 4) === entry.compressedBytes
      && readUint32(view, offset + 8) === entry.uncompressedBytes;
  }
  if (from + 16 <= limit && readUint32(view, from) === dataDescriptorSignature && matches(from + 4)) return from + 16;
  if (matches(from)) return from + 12;
  throw invalidZip();
}

function checkExtraFields(view: DataView, from: number, length: number): void {
  const end = from + length;
  let offset = from;
  while (offset < end) {
    if (offset + 4 > end) throw invalidZip();
    const tag = readUint16(view, offset);
    const size = readUint16(view, offset + 2);
    if (tag === 1 || tag === 0x7075) throw unsupportedFeature();
    offset += 4 + size;
  }
  if (offset !== end) throw invalidZip();
}

function readEntryKind(externalAttributes: number, path: string): ParsedZipArchiveEntry['kind'] {
  const directory = path.endsWith('/');
  const fileType = (externalAttributes >>> 16) & 0o170000;
  if (fileType === 0o120000) return 'symbolic-link';
  if ((externalAttributes & 0x08) !== 0) return 'other';
  if (fileType !== 0 && fileType !== (directory ? 0o040000 : 0o100000)) return 'other';
  if (!directory && (externalAttributes & 0x10) !== 0) return 'other';
  return directory ? 'directory' : 'file';
}

function decodeName(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    throw new ZipArchiveError(zipArchiveErrorCodes.invalidZip, {}, error);
  }
}

function readUint16(view: DataView, offset: number): number {
  if (offset < 0 || offset + 2 > view.byteLength) {
    throw invalidZip();
  }
  return view.getUint16(offset, true);
}

function readUint32(view: DataView, offset: number): number {
  if (offset < 0 || offset + 4 > view.byteLength) {
    throw invalidZip();
  }
  return view.getUint32(offset, true);
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalidZip(): ZipArchiveError {
  return new ZipArchiveError(zipArchiveErrorCodes.invalidZip);
}

function unsupportedFeature(): ZipArchiveError {
  return new ZipArchiveError(zipArchiveErrorCodes.unsupportedZipFeature);
}
