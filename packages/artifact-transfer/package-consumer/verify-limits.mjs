import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { getHeapStatistics } from 'node:v8';
import { createArtifactTransferSession, transferArtifactStream } from '@openge/forge-artifact-transfer';

const MiB = 1024 ** 2, chunkBytes = 256 * 1024;
const defaultHeap = Number(execFileSync(process.execPath, ['-p', "require('node:v8').getHeapStatistics().heap_size_limit"], {
  encoding: 'utf8', windowsHide: true,
}));
assert.ok(Number.isSafeInteger(defaultHeap) && defaultHeap > chunkBytes);
const requestedLimit = Number(process.argv[2]);
assert.ok(Number.isSafeInteger(requestedLimit) && requestedLimit > 0, 'Supply the acceptance byte limit');
const limit = Math.min(defaultHeap, requestedLimit);
const memoryLimits = { heapUsed: 96 * MiB, external: 64 * MiB, rss: 128 * MiB };
const restrictedHeap = getHeapStatistics().heap_size_limit;
assert.ok(restrictedHeap <= memoryLimits.heapUsed, 'Use --max-old-space-size=80 --max-semi-space-size=4');
const sourceChunk = Uint8Array.from({ length: chunkBytes }, (_, i) => i % 251);
const initial = process.memoryUsage(), peak = { ...initial };
const report = { node: process.version, defaultHeap, restrictedHeap, requestedLimit, limit, chunkBytes, memoryLimits,
  initial, peak, samples: 0, runs: [] };
function enforce(key, actual, allowed) {
  if (actual > allowed) throw new Error('MEMORY_LIMIT ' + key + ' ' + actual + ' > ' + allowed);
}
function sample() {
  const memory = process.memoryUsage();
  for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], memory[key]);
  report.maxRssBytes = process.resourceUsage().maxRSS * 1024;
  report.samples++;
  for (const key of ['heapUsed', 'external']) enforce(key, peak[key], memoryLimits[key]);
  enforce('rss', Math.max(peak.rss, report.maxRssBytes), memoryLimits.rss);
}
function session() {
  return createArtifactTransferSession({ maxFiles: 2, maxConcurrentFiles: 1, maxFileBytes: limit,
    maxTotalBytes: limit, maxChunkBytes: chunkBytes, timeoutMilliseconds: 600_000, closeTimeoutMilliseconds: 1500 });
}
async function run(batch, offered, expectedCode, expectedWritten) {
  const observation = { offered, produced: 0, written: 0, pulls: 0, writes: 0, commits: 0, aborts: 0, expectedCode };
  report.runs.push(observation);
  const oracle = createHash('sha256'), start = performance.now();
  let memoryError;
  const work = transferArtifactStream({ session: batch, source: { async *open(_signal, readBudget) {
    assert.ok(readBudget);
    while (observation.produced < offered) {
      assert.equal(observation.pulls, observation.writes);
      const remaining = (observation.produced < limit ? Math.min(offered, limit) : offered) - observation.produced;
      const length = Math.min(chunkBytes, remaining, readBudget.maxChunkBytes);
      if (observation.written === expectedWritten && expectedCode) {
        observation.overflowProbeBytes = length;
        assert.equal(readBudget.maxChunkBytes, 1);
      }
      observation.pulls++; observation.produced += length;
      yield sourceChunk.subarray(0, length);
    }
  } }, sink: {
    async write(bytes) {
      assert.ok(bytes.byteLength <= expectedWritten - observation.written, 'forbidden write');
      observation.writes++; observation.written += bytes.byteLength; oracle.update(bytes);
      try { sample(); } catch (error) { memoryError = error; throw error; }
    },
    async commit(actual) {
      observation.commits++; assert.equal(actual.sha256, oracle.digest('hex'));
    },
    async abort() { observation.aborts++; },
  } });
  try {
    if (expectedCode === null) {
      observation.result = await work;
      assert.equal(observation.result.byteLength, expectedWritten);
    } else {
      await assert.rejects(work, { code: expectedCode, commit: 'not-started', cleanup: 'complete' });
    }
  } catch (error) {
    throw memoryError ?? error;
  } finally {
    observation.elapsedMs = performance.now() - start;
  }
  assert.equal(observation.produced, offered);
  assert.equal(observation.written, expectedWritten);
  assert.equal(observation.commits, expectedCode === null ? 1 : 0);
  assert.equal(observation.aborts, expectedCode === null ? 0 : 1);
  if (expectedCode) assert.equal(observation.overflowProbeBytes, 1);
  sample();
}
try {
  sample();
  const shared = session();
  await run(shared, limit, null, limit);
  await run(shared, 1, 'TOTAL_BYTE_LIMIT', 0);
  await run(session(), limit + 1, 'FILE_BYTE_LIMIT', limit);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error); process.exitCode = 1;
}
process.stdout.write(JSON.stringify(report) + '\n');
