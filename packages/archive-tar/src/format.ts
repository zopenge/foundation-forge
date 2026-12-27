import { TarArchiveError } from './contracts.js';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const invalid = (): never => { throw new TarArchiveError('INVALID_TAR'); };

function text(bytes: Uint8Array): string {
  try { return decoder.decode(bytes); }
  catch (error) { throw new TarArchiveError('INVALID_TAR', error); }
}

function field(data: Uint8Array): string {
  const end = data.indexOf(0);
  if (end < 0) return text(data);
  if (data.subarray(end).some(byte => byte !== 0)) invalid();
  return text(data.subarray(0, end));
}

function octal(data: Uint8Array): number {
  const digits = /^ *([0-7]+)[ \0]*$/u.exec(text(data))?.[1];
  if (!digits) return invalid();
  return Number.parseInt(digits, 8);
}

export function readHeader(block: Uint8Array, extendedPath?: string) {
  let checksum = 0;
  for (const [index, byte] of block.entries()) checksum += index >= 148 && index < 156 ? 32 : byte;
  if (octal(block.subarray(148, 156)) !== checksum) invalid();

  const magic = text(block.subarray(257, 265));
  const ustar = magic === 'ustar\x0000';
  if (!ustar && magic !== 'ustar  \0' && magic !== '\0'.repeat(8)) invalid();
  const type = text(block.subarray(156, 157));
  const size = octal(block.subarray(124, 136));
  const prefix = ustar ? field(block.subarray(345, 500)) : '';
  const name = extendedPath ?? ((prefix ? prefix + '/' : '') + field(block.subarray(0, 100)));
  return { name, size, type };
}

const informational = new Set(['mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment']);

// PAX 记录的长度含长度字段本身，单位是字节，不能用 JS 字符串下标切分。
export function readExtension(type: string, data: Uint8Array) {
  if (type === 'L') {
    const path = field(data);
    if (!path) invalid();
    return { path };
  }
  const seen = new Set<string>();
  let path: string | undefined;
  let size: number | undefined;
  for (let start = 0; start < data.length;) {
    const space = data.indexOf(32, start);
    if (space <= start || space - start > 15) invalid();
    const digits = text(data.subarray(start, space));
    const end = start + Number(digits);
    if (!/^[1-9]\d*$/u.test(digits) || end > data.length || end < space + 4 || data[end - 1] !== 10) invalid();
    const record = text(data.subarray(space + 1, end - 1));
    const equals = record.indexOf('=');
    const key = record.slice(0, equals);
    const value = record.slice(equals + 1);
    if (equals < 1 || seen.has(key) || record.includes('\0')) invalid();
    seen.add(key);
    if (type === 'x' && key === 'path') {
      if (!value) invalid();
      path = value;
    } else if (type === 'x' && key === 'size') {
      if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) invalid();
      size = Number(value);
    } else if (!informational.has(key)) {
      throw new TarArchiveError('UNSUPPORTED_ENTRY');
    }
    start = end;
  }
  return { path, size };
}
