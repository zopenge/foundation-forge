import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { inspectTarArchive } from '../src/index.js';
import { member, pax, tar } from './fixtures.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const plain = { format: 'tar' } as const;
const compressed = { format: 'tgz' } as const;
const bytes = tar(member('tree/', '', '5'), member('a', 'abc', '0', 'tree'), member('empty'));
const packed = gzipSync(bytes);

test.each([plain, compressed])('checks every member but retains only selected bytes ($format)', async options => {
  const input = Buffer.from(options.format === 'tgz' ? packed : bytes);
  const readFiles = ['tree/a'];
  const result = inspectTarArchive(input, { ...options, readFiles });
  input.fill(0);
  readFiles.length = 0;
  const actual = await result;
  expect(actual.summary).toMatchObject({ entryCount: 3, fileCount: 2, directoryCount: 1, expandedBytes: 3 });
  expect(actual.tarBytes).toBe(bytes.length);
  expect(actual.entries).toEqual([
    { path: 'tree', kind: 'directory' },
    { path: 'tree/a', kind: 'file', uncompressedBytes: 3, sha256: sha('abc'), bytes: Uint8Array.of(97, 98, 99) },
    { path: 'empty', kind: 'file', uncompressedBytes: 0, sha256: sha('') },
  ]);
});

test('requires the requested files and distinguishes compressed, expanded and retained budgets', async () => {
  const limits = { maxArchiveBytes: packed.length, maxTarBytes: bytes.length, maxExpandedBytes: 3,
    maxEntryBytes: 3, maxEntries: 3, maxRetainedBytes: 3 };
  await expect(inspectTarArchive(packed, { ...compressed, limits, readFiles: ['tree/a'] })).resolves.toBeDefined();
  for (const key of Object.keys(limits)) {
    const value = Reflect.get(limits, key);
    await expect(inspectTarArchive(packed, { ...compressed, readFiles: ['tree/a'],
      limits: { ...limits, [key]: value - 1 } })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  }
  await expect(inspectTarArchive(bytes, { ...plain, readFiles: ['missing'] })).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' });
  await expect(inspectTarArchive(bytes, { ...plain, limits: { maxEntries: 0 } })).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  await expect(inspectTarArchive(bytes, { ...plain, limits: { maxTarBytes: 512 } })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
});

test('distinguishes invalid inputs from gzip failures and checks the real byte view', async () => {
  const detached = new Uint8Array(16);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  await expect(inspectTarArchive(detached, compressed)).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  const disguised = Object.defineProperty(Buffer.from(packed), 'byteLength', { value: 1 });
  await expect(inspectTarArchive(disguised, { ...compressed, limits: { maxArchiveBytes: 1 } }))
    .rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  await expect(inspectTarArchive(gzipSync(bytes.subarray(0, -512)), compressed))
    .rejects.toMatchObject({ code: 'INVALID_TAR' });
});

test('rejects conflicting paths, even when they occur after a requested member', async () => {
  const root = member('dir/a', 'ok');
  for (const other of [member('dir/a'), member('dir'), member('dir/a/child'), member('Dir/b'), member('dir/A'),
    member('../outside'), member('con.txt'), member('/absolute'), member('x\\y'), member('bad/'), member('dir//')]) {
    await expect(inspectTarArchive(tar(root, other), { ...plain, readFiles: ['dir/a'], pathCaseSensitivity: 'case-insensitive' }))
      .rejects.toMatchObject({ code: 'UNSAFE_ARCHIVE' });
  }
  await expect(inspectTarArchive(tar(root, member('dir/A')), { ...plain, pathCaseSensitivity: 'case-sensitive' }))
    .resolves.toMatchObject({ summary: { fileCount: 2 } });
});

test('requires complete gzip and tar framing, checksum, sizes and unambiguous endings', async () => {
  const badChecksum = Buffer.from(bytes);
  badChecksum[0] = 0;
  const badPadding = Buffer.from(bytes);
  badPadding[1028] = 99;
  for (const data of [badChecksum, badPadding, bytes.subarray(0, -512), bytes.subarray(0, 1044),
    bytes.subarray(0, -1), Buffer.concat([bytes, bytes]), member('incomplete', 'body'), Buffer.alloc(0)]) {
    await expect(inspectTarArchive(data, plain)).rejects.toMatchObject({ code: 'INVALID_TAR' });
  }
  const badGzip = Buffer.from(packed);
  badGzip.writeUInt32LE((badGzip.readUInt32LE(badGzip.length - 8) ^ 1) >>> 0, badGzip.length - 8);
  for (const data of [bytes, packed.subarray(0, -1), badGzip, Buffer.concat([packed, Buffer.of(0, 42)])]) {
    await expect(inspectTarArchive(data, compressed)).rejects.toMatchObject({ code: 'INVALID_GZIP' });
  }
  await expect(inspectTarArchive(packed, plain)).rejects.toMatchObject({ code: 'INVALID_TAR' });
});

test('keeps directory entries visible for caller policy and refuses links, devices and sparse files', async () => {
  for (const type of ['1', '2', '3', '4', '6', 'K', 'S', '7']) {
    await expect(inspectTarArchive(tar(member('special', '', type)), plain)).rejects.toMatchObject({ code: 'UNSUPPORTED_ENTRY' });
  }
  await expect(inspectTarArchive(tar(member('dir/', 'a', '5')), plain)).rejects.toMatchObject({ code: 'INVALID_TAR' });
  await expect(inspectTarArchive(tar(), plain)).resolves.toMatchObject({ entries: [] });
});

test('handles bounded PAX and GNU long paths, including UTF-8 and conflicting overrides', async () => {
  const path = 'docs/' + '文'.repeat(50) + '.md';
  for (const extended of [member('pax', pax('mtime', '0.25') + pax('path', path), 'x'),
    member('././@LongLink', path + '\0', 'L')]) {
    const input = tar(extended, member('short', 'text'));
    const { entries } = await inspectTarArchive(input, { ...plain, readFiles: [path] });
    expect(entries).toMatchObject([{ path, sha256: sha('text') }]);
    await expect(inspectTarArchive(tar(extended), plain)).rejects.toMatchObject({ code: 'INVALID_TAR' });
    await expect(inspectTarArchive(input, { ...plain, limits: { maxMetadataBytes: 10 } })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  }
  for (const value of ['9 path=x', pax('path', 'a') + pax('path', 'b'), pax('GNU.sparse.size', '99'),
    pax('path', '../escape'), pax('size', '101')]) {
    await expect(inspectTarArchive(tar(member('pax', value, 'x'), member('a')), plain)).rejects.toThrow();
  }
});

test('checks cumulative extension metadata and requires local overrides to apply to just one entry', async () => {
  const global = pax('comment', 'notes');
  const local = pax('path', 'selected') + pax('size', '3');
  const input = tar(member('global', global, 'g'), member('local', local, 'x'), member('short', 'abc'), member('other'));
  const total = Buffer.byteLength(global + local);
  await expect(inspectTarArchive(input, { ...plain, limits: { maxMetadataBytes: total } }))
    .resolves.toMatchObject({ entries: [{ path: 'selected', uncompressedBytes: 3 }, { path: 'other' }] });
  await expect(inspectTarArchive(input, { ...plain, limits: { maxMetadataBytes: total - 1 } }))
    .rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  await expect(inspectTarArchive(tar(member('global', local, 'g'), member('short', 'abc')), plain))
    .rejects.toMatchObject({ code: 'UNSUPPORTED_ENTRY' });
});

test('can cancel before work and during a multi-chunk read without returning partial results', async () => {
  await expect(inspectTarArchive(bytes, { ...plain, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'ABORTED' });
  const text = 'z'.repeat(300_000);
  const input = gzipSync(tar(member('large', text)));
  const controller = new AbortController();
  const result = inspectTarArchive(input, { ...compressed, signal: controller.signal });
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: 'ABORTED' });
  await expect(inspectTarArchive(input, compressed)).resolves.toMatchObject({ entries: [{ sha256: sha(text) }] });
});
