import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLinuxDurableArtifactFilesystem, createWindowsNtfsDurableArtifactFilesystem } from '@openge/forge-generated-artifacts/node';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createArtifactTransferSession, transferArtifactStream, verifyArtifactStream } from '../src/index.js';
import { createNodeArtifactSource, createNodeArtifactStagingSink } from '../src/node.js';

const limits = { maxFiles: 4, maxConcurrentFiles: 1, maxFileBytes: 32, maxTotalBytes: 64,
  maxChunkBytes: 4, timeoutMilliseconds: 5000, closeTimeoutMilliseconds: 1000 };
const expected = { byteLength: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
let root: string;
beforeEach(async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url));
  await mkdir(tmp, { recursive: true });
  root = await mkdtemp(join(tmp, 'transfer-node-'));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

test('limits the Node read buffer before reading when the source requests a larger chunk than the session permits', async () => {
  await writeFile(join(root, 'input'), 'abc');
  const source = createNodeArtifactSource({ rootDirectory: root, path: 'input', chunkBytes: 8 });
  const session = createArtifactTransferSession({ ...limits, maxChunkBytes: 2 });
  const written: number[] = [];
  await expect(transferArtifactStream({ session, source, expected, sink: {
    async write(bytes) { written.push(bytes.byteLength); }, async commit() {}, async abort() {},
  } })).resolves.toMatchObject(expected);
  expect(written).toEqual([2, 1]);
});

test('stages verified bytes, separately promotes the file, and reads back the installed bytes', async () => {
  const filesystem = await (process.platform === 'win32' ? createWindowsNtfsDurableArtifactFilesystem() : createLinuxDurableArtifactFilesystem());
  const session = createArtifactTransferSession(limits);
  await writeFile(join(root, 'input'), 'abc');
  const source = createNodeArtifactSource({ rootDirectory: root, path: 'input', chunkBytes: 2 });
  const sink = createNodeArtifactStagingSink({ filesystem, rootDirectory: root, path: 'stage/item', mode: 'exclusive' });
  await expect(transferArtifactStream({ session, source, sink, expected })).resolves.toMatchObject(expected);
  await expect(lstat(join(root, 'final'))).rejects.toMatchObject({ code: 'ENOENT' });
  await filesystem.promoteStagedArtifact(root, 'stage/item', 'final', { mode: 'exclusive' });
  expect(await readFile(join(root, 'final'), 'utf8')).toBe('abc');
  await expect(verifyArtifactStream({ session, source: createNodeArtifactSource({ rootDirectory: root, path: 'final', chunkBytes: 1 }), expected })).resolves.toEqual(expected);
});

test('never publishes on mismatch, including when the stage path already exists', async () => {
  const filesystem = await (process.platform === 'win32' ? createWindowsNtfsDurableArtifactFilesystem() : createLinuxDurableArtifactFilesystem());
  await writeFile(join(root, 'stage'), 'original');
  await writeFile(join(root, 'input'), 'abd');
  const session = createArtifactTransferSession(limits);
  const source = createNodeArtifactSource({ rootDirectory: root, path: 'input', chunkBytes: 2 });
  const sink = createNodeArtifactStagingSink({ filesystem, rootDirectory: root, path: 'stage', mode: 'replace' });
  await expect(transferArtifactStream({ session, source, sink, expected })).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH', cleanup: 'complete' });
  expect(await readFile(join(root, 'stage'), 'utf8')).toBe('original');
});

test('rejects unsafe names, nonregular files and directory links even when the resolved bytes are inside the root', async () => {
  const session = createArtifactTransferSession(limits);
  for (const path of ['../other', 'CON', 'x:stream']) {
    expect(() => createNodeArtifactSource({ rootDirectory: root, path, chunkBytes: 2 })).toThrowError(expect.objectContaining({ code: 'INVALID_OPTIONS' }));
  }
  await mkdir(join(root, 'real'));
  await writeFile(join(root, 'real', 'data'), 'abc');
  await symlink(join(root, 'real'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const path of ['alias/data', 'real']) {
    const source = createNodeArtifactSource({ rootDirectory: root, path, chunkBytes: 2 });
    await expect(verifyArtifactStream({ session, source, expected })).rejects.toMatchObject({ code: 'SOURCE_FAILED' });
  }
});
