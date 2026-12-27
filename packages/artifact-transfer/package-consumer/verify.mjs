import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { createArtifactTransferSession, transferArtifactStream, verifyArtifactStream } from '@openge/forge-artifact-transfer';
import { assertHttpRangeResponse, createHttpRangeArtifactSource, planHttpRange } from '@openge/forge-artifact-transfer/http';
import { createNodeArtifactSource, createNodeArtifactStagingSink } from '@openge/forge-artifact-transfer/node';
import { createLinuxDurableArtifactFilesystem, createWindowsNtfsDurableArtifactFilesystem } from '@openge/forge-generated-artifacts/node';

assert.ok(process.env.PACKAGE_CONSUMER_TYPESCRIPT, 'CONSUMER_TYPESCRIPT_REQUIRED');
execFileSync(process.execPath, [process.env.PACKAGE_CONSUMER_TYPESCRIPT, '-p',
  fileURLToPath(new URL('./tsconfig.json', import.meta.url)), '--pretty', 'false'], { windowsHide: true, stdio: 'inherit' });

const session = createArtifactTransferSession({ maxFiles: 3, maxConcurrentFiles: 1, maxFileBytes: 3, maxTotalBytes: 9,
  maxChunkBytes: 2, timeoutMilliseconds: 10_000, closeTimeoutMilliseconds: 1000 });
const abc = { byteLength: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
const limitsFixture = fileURLToPath(new URL('./verify-limits.mjs', import.meta.url));
const limitsReport = JSON.parse(execFileSync(process.execPath, [
  '--max-old-space-size=80', '--max-semi-space-size=4', limitsFixture, '524288',
], { encoding: 'utf8', windowsHide: true }));
assert.equal(limitsReport.status, 'passed');
const suffix = { byteLength: 10, startOffset: 3, segmentBytes: 4 };
const interval = planHttpRange(suffix);
assert.deepEqual(interval, { start: 3, end: 6, length: 4, totalBytes: 10, range: 'bytes=3-6' });
assert.equal(planHttpRange({ ...suffix, startOffset: 10 }), undefined);
const metadata = { status: 206, headers: new globalThis.Headers({ 'Content-Range': 'bytes 3-6/10', ETag: '"v1"' }) };
assertHttpRangeResponse(interval, metadata, '"v1"');
assert.throws(() => assertHttpRangeResponse(interval, metadata, '"v2"'), { code: 'SOURCE_FAILED' });
const ranges = [];
const server = createServer(({ headers, url }, response) => {
  ranges.push(headers.range);
  if (url === '/ten') {
    const first = headers.range === 'bytes=3-6';
    response.writeHead(206, { 'Content-Range': first ? 'bytes 3-6/10' : 'bytes 7-9/10', ETag: '"v1"' });
    response.end(first ? Uint8Array.of(3, 4, 5, 6) : Uint8Array.of(7, 8, 9));
    return;
  }
  const first = headers.range === 'bytes=0-1';
  response.writeHead(206, { 'Content-Range': first ? 'bytes 0-1/3' : 'bytes 2-2/3' });
  response.end(first ? 'ab' : 'c');
});
server.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/file`;
  const source = createHttpRangeArtifactSource({
    byteLength: 3, segmentBytes: 2, maxConcurrentRequests: 2, maxBufferedBytes: 3,
    segmentSha256: ['ab', 'c'].map(value => createHash('sha256').update(value).digest('hex')),
    request: ({ range, signal }) => globalThis.fetch(url, { headers: { Range: range }, signal }),
  });
  assert.deepEqual(await verifyArtifactStream({ session, source, expected: abc }), abc);
  assert.deepEqual(ranges.sort(), ['bytes=0-1', 'bytes=2-2']);
  const resumed = createHttpRangeArtifactSource({
    ...suffix, maxConcurrentRequests: 1, maxBufferedBytes: 4, expectedETag: '"v1"',
    request: ({ range, signal }) => globalThis.fetch(new URL('/ten', url), { headers: { Range: range }, signal }),
  });
  const received = [];
  for await (const bytes of resumed.open(new globalThis.AbortController().signal)) received.push(...bytes);
  assert.deepEqual(received, [3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(ranges.slice(2), ['bytes=3-6', 'bytes=7-9']);
} finally {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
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
