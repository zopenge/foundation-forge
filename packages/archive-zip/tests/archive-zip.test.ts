import { expect, test, vi } from 'vitest';
import { Zip, ZipDeflate } from 'fflate';

import {
  decodeZipArchive,
  decodeZipArchiveAsync,
  encodeZipArchive,
  inspectZipArchive,
} from '../src/index.js';

test.each(['store', 'deflate'] as const)(
  'round-trips deterministic ZIP32 %s archives with sorted UTF-8 paths',
  (compression) => {
    const entries = [
      { bytes: new TextEncoder().encode('资料'), kind: 'file' as const, path: '资料/b.txt' },
      { kind: 'directory' as const, path: '资料/' },
      { bytes: Uint8Array.of(1, 2, 3), kind: 'file' as const, path: 'a.bin' },
    ];

    const first = encodeZipArchive(entries, { compression });
    const second = encodeZipArchive(entries, { compression });

    expect(first).toEqual(second);
    expect(decodeZipArchive(first).entries).toEqual([
      { bytes: Uint8Array.of(1, 2, 3), kind: 'file', path: 'a.bin' },
      { kind: 'directory', path: '资料/' },
      { bytes: new TextEncoder().encode('资料'), kind: 'file', path: '资料/b.txt' },
    ]);
  },
);

test('inspects compressed metadata and archive safety totals', () => {
  const archive = encodeZipArchive([
    { bytes: Uint8Array.of(1, 2, 3), kind: 'file', path: 'a.bin' },
    { kind: 'directory', path: 'empty/' },
  ], { compression: 'store' });

  expect(inspectZipArchive(archive)).toEqual({
    entries: [
      {
        compressedBytes: 3,
        compression: 'store',
        crc32: 1_438_416_925,
        kind: 'file',
        path: 'a.bin',
        uncompressedBytes: 3,
      },
      {
        compressedBytes: 0,
        compression: 'store',
        crc32: 0,
        kind: 'directory',
        path: 'empty/',
        uncompressedBytes: 0,
      },
    ],
    summary: { directoryCount: 1, entryCount: 2, expandedBytes: 3, fileCount: 1 },
  });
});

test('rejects declared expanded bytes above the configured limit', () => {
  const archive = encodeZipArchive([
    { bytes: new Uint8Array(32), kind: 'file', path: 'large.bin' },
  ], { compression: 'deflate' });

  expect(() => decodeZipArchive(archive, {
    limits: { maxExpandedBytes: 8 },
  })).toThrowError(expect.objectContaining({ code: 'UNSAFE_ARCHIVE' }));
});

test('rejects ZIP entries marked as symbolic links', () => {
  const archive = encodeZipArchive([
    { bytes: Uint8Array.of(1), kind: 'file', path: 'link' },
  ], { compression: 'store' }).slice();
  const centralOffset = findSignature(archive, 0x02014b50);
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  view.setUint8(centralOffset + 5, 3);
  view.setUint32(centralOffset + 38, (0o120777 << 16) >>> 0, true);

  expect(() => inspectZipArchive(archive)).toThrowError(
    expect.objectContaining({ code: 'UNSAFE_ARCHIVE' }),
  );
});

test('rejects content whose CRC no longer matches the central directory', () => {
  const archive = encodeZipArchive([
    { bytes: Uint8Array.of(1, 2, 3), kind: 'file', path: 'a.bin' },
  ], { compression: 'store' }).slice();
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const nameLength = view.getUint16(26, true);
  const extraLength = view.getUint16(28, true);
  const dataOffset = 30 + nameLength + extraLength;
  archive[dataOffset] = (archive[dataOffset] ?? 0) ^ 0xff;

  expect(() => decodeZipArchive(archive)).toThrowError(
    expect.objectContaining({ code: 'CRC_MISMATCH' }),
  );
});

test('rejects ZIP64 markers instead of guessing an archive shape', () => {
  const archive = encodeZipArchive([], { compression: 'store' }).slice();
  const endOffset = findSignature(archive, 0x06054b50);
  new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    .setUint16(endOffset + 10, 0xffff, true);

  expect(() => inspectZipArchive(archive)).toThrowError(
    expect.objectContaining({ code: 'UNSUPPORTED_ZIP_FEATURE' }),
  );
});

test('rejects a local header whose path differs from its central directory entry', () => {
  const archive = encodeZipArchive([
    { bytes: Uint8Array.of(1), kind: 'file', path: 'a.bin' },
  ], { compression: 'store' }).slice();
  archive[30] = 'b'.charCodeAt(0);

  expect(() => inspectZipArchive(archive)).toThrowError(
    expect.objectContaining({ code: 'INVALID_ZIP' }),
  );
});

test('rejects inconsistent local sizes and a truncated archive before opening payloads', () => {
  const archive = encodeZipArchive([
    { bytes: Uint8Array.of(1, 2), kind: 'file', path: 'a.bin' },
  ], { compression: 'store' });
  const damaged = archive.slice();
  new DataView(damaged.buffer).setUint32(22, 1, true);
  expect(() => inspectZipArchive(damaged)).toThrowError(expect.objectContaining({ code: 'INVALID_ZIP' }));
  expect(() => inspectZipArchive(archive.subarray(0, archive.length - 1)))
    .toThrowError(expect.objectContaining({ code: 'INVALID_ZIP' }));
});

test('rejects a deflated member whose declared length only covers a prefix of the actual bytes', async () => {
  const data = new Uint8Array(4096).fill(33);
  const archive = encodeZipArchive([{ bytes: data, kind: 'file', path: 'a.bin' }], { compression: 'deflate' });
  const prefix = encodeZipArchive([{ bytes: data.subarray(0, 3), kind: 'file', path: 'a.bin' }], { compression: 'store' });
  const crc = inspectZipArchive(prefix).entries[0]?.crc32 ?? 0;
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const central = findSignature(archive, 0x02014b50);
  view.setUint32(14, crc, true);
  view.setUint32(22, 3, true);
  view.setUint32(central + 16, crc, true);
  view.setUint32(central + 24, 3, true);
  expect(() => decodeZipArchive(archive)).toThrowError(expect.objectContaining({ code: 'EXPANDED_SIZE_MISMATCH' }));
  const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
  const release = vi.spyOn(ReadableStreamDefaultReader.prototype, 'releaseLock');
  const pipe = vi.spyOn(ReadableStream.prototype, 'pipeTo');
  try {
    await expect(decodeZipArchiveAsync(archive)).rejects.toMatchObject({ code: 'EXPANDED_SIZE_MISMATCH' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(cancel.mock.contexts[0]).toBe(release.mock.contexts[0]);
    expect(pipe.mock.contexts[0]).toHaveProperty('locked', false);
    expect(pipe.mock.calls[0]?.[0].locked).toBe(false);
  } finally {
    cancel.mockRestore();
    release.mockRestore();
    pipe.mockRestore();
  }
});

test('handles mixed compression and presents frozen metadata before examining payload bytes', async () => {
  const entries = [
    { bytes: Uint8Array.of(1), compression: 'store' as const, kind: 'file' as const, path: 'a.bin' },
    { bytes: new Uint8Array(600).fill(7), kind: 'file' as const, path: 'b.bin' },
  ];
  const archive = encodeZipArchive(entries, { compression: 'deflate' });
  expect(inspectZipArchive(archive).entries.map(entry => entry.compression)).toEqual(['store', 'deflate']);
  await expect(decodeZipArchiveAsync(archive)).resolves.toEqual(decodeZipArchive(archive));
  const policyError = new Error('fixture policy rejected metadata');
  archive[35] = (archive[35] ?? 0) ^ 1;
  await expect(decodeZipArchiveAsync(archive, {
    validateEntries(metadata) {
      expect(Object.isFrozen(metadata)).toBe(true);
      expect(metadata.every(entry => Object.isFrozen(entry))).toBe(true);
      throw policyError;
    },
  })).rejects.toBe(policyError);
  await expect(decodeZipArchiveAsync(archive)).rejects.toMatchObject({ code: 'CRC_MISMATCH' });
});

test('rejects overlapping member spans at inspection', () => {
  const archive = encodeZipArchive([
    { bytes: Uint8Array.of(1), kind: 'file', path: 'a.bin' },
    { bytes: Uint8Array.of(2), kind: 'file', path: 'b.bin' },
  ], { compression: 'store' });
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const central = findSignature(archive, 0x02014b50);
  view.setUint32(18, 2, true);
  view.setUint32(22, 2, true);
  view.setUint32(central + 20, 2, true);
  view.setUint32(central + 24, 2, true);
  expect(() => inspectZipArchive(archive)).toThrowError(expect.objectContaining({ code: 'INVALID_ZIP' }));
});

test('accepts and validates a ZIP32 data descriptor from a streamed ZIP producer', async () => {
  const data = Uint8Array.of(1, 2, 3);
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  const member = new ZipDeflate('a.bin');
  zip.add(member);
  member.push(data, true);
  zip.end();
  const archive = Buffer.concat(chunks);
  expect(await decodeZipArchiveAsync(archive)).toEqual({ entries: [{ bytes: data, kind: 'file', path: 'a.bin' }] });
  const descriptor = findSignature(archive, 0x08074b50);
  new DataView(archive.buffer, archive.byteOffset, archive.byteLength).setUint32(descriptor + 12, 2, true);
  expect(() => inspectZipArchive(archive)).toThrowError(expect.objectContaining({ code: 'INVALID_ZIP' }));
});

test('rejects duplicate source paths and oversized archive bytes', () => {
  expect(() => encodeZipArchive([
    { bytes: Uint8Array.of(1), kind: 'file', path: 'same' },
    { bytes: Uint8Array.of(2), kind: 'file', path: 'same' },
  ], { compression: 'store' })).toThrowError(
    expect.objectContaining({ code: 'DUPLICATE_ENTRY' }),
  );

  const archive = encodeZipArchive([], { compression: 'store' });
  expect(() => inspectZipArchive(archive, {
    limits: { maxArchiveBytes: archive.length - 1 },
  })).toThrowError(expect.objectContaining({ code: 'ARCHIVE_TOO_LARGE' }));
});

function findSignature(bytes: Uint8Array, signature: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index <= bytes.length - 4; index += 1) {
    if (view.getUint32(index, true) === signature) {
      return index;
    }
  }
  throw new Error('fixture signature not found');
}
