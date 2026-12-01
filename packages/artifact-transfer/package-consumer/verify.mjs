import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { createArtifactTransferSession, transferArtifactStream, verifyArtifactStream } from '@openge/forge-artifact-transfer';
import { createNodeArtifactSource, createNodeArtifactStagingSink } from '@openge/forge-artifact-transfer/node';
import { createLinuxDurableArtifactFilesystem, createWindowsNtfsDurableArtifactFilesystem } from '@openge/forge-generated-artifacts/node';

const session = createArtifactTransferSession({ maxFiles: 3, maxConcurrentFiles: 1, maxFileBytes: 3, maxTotalBytes: 9,
  maxChunkBytes: 2, timeoutMilliseconds: 10_000, closeTimeoutMilliseconds: 1000 });
const abc = { byteLength: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
const limitsFixture = fileURLToPath(new URL('./verify-limits.mjs', import.meta.url));
const limitsReport = JSON.parse(execFileSync(process.execPath, [
  '--max-old-space-size=80', '--max-semi-space-size=4', limitsFixture, '524288',
], { encoding: 'utf8', windowsHide: true }));
assert.equal(limitsReport.status, 'passed');
const root = await mkdtemp(join(process.cwd(), 'transfer-consumer-'));
try {
  const io = process.platform === 'win32' ? await createWindowsNtfsDurableArtifactFilesystem() : await createLinuxDurableArtifactFilesystem();
  await writeFile(join(root, 'input'), 'abc');
  const source = createNodeArtifactSource({ rootDirectory: root, path: 'input', chunkBytes: 2 });
  const sink = createNodeArtifactStagingSink({ filesystem: io, rootDirectory: root, path: 'inbound/verified', mode: 'exclusive' });
  assert.deepEqual(await transferArtifactStream({ session, source, sink, expected: abc }), { status: 'committed', ...abc });
  await io.promoteStagedArtifact(root, 'inbound/verified', 'outbound/final', { mode: 'exclusive' });
  const installed = createNodeArtifactSource({ rootDirectory: root, path: 'outbound/final', chunkBytes: 1 });
  assert.deepEqual(await verifyArtifactStream({ session, source: installed, expected: abc }), abc);
  assert.equal(await readFile(join(root, 'outbound/final'), 'utf8'), 'abc');
} finally {
  await rm(root, { recursive: true, force: true });
}
