import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureTestTemporaryDirectory } from '../test-temporary-directory.mjs';

const binding = { commit: 'a'.repeat(40), source: 'b'.repeat(64), node: 'v24.11.1', workers: 1, run: '42', attempt: '1' };
const audit = { limit: 1, activeWorkers: 0, peakWorkers: 1, started: 3, finished: 3,
  failed: false, observedWorkerLimit: 2, observedPeakWorkers: 2, remainingWorkers: [] };
const part = index => ({ schemaVersion: 1, kind: 'ci-coverage-shard', shard: { index, count: 2 }, binding,
  files: [`packages/p/tests/${index}.test.ts`], passed: 1, skipped: 0, blobSha256: 'c'.repeat(64), audit });
const files = [part(1).files[0], part(2).files[0]];

test('Windows coverage waits for the newest sibling result from this run', async () => {
  const { inspectCoverageJobs } = await import('../ci-coverage-jobs.mjs');
  const run = { id: '42', revision: binding.commit, attempt: 2, index: 3, count: 4, platform: 'windows-2025' };
  const job = (index, attempt = 1, overrides = {}) => ({ name: `windows-2025 / Node.js 24 / shard ${index}`,
    id: index + 10 * attempt, run_id: 42, head_sha: run.revision, run_attempt: attempt,
    status: 'completed', conclusion: 'success', ...overrides });
  const first = job(1), second = job(2), merge = job(3, 2, { status: 'in_progress', conclusion: null }), fourth = job(4);
  assert.equal(inspectCoverageJobs(run, [first, merge, fourth]), undefined);
  assert.equal(inspectCoverageJobs(run, [first, second, merge, fourth, job(2, 2, { status: 'queued', conclusion: null })]), undefined);
  assert.throws(() => inspectCoverageJobs(run, [first, second, merge, fourth, job(2, 2, { conclusion: 'failure' })]), /CI_COVERAGE_SHARD_FAILED/u);
  assert.throws(() => inspectCoverageJobs(run, [first, second, merge, job(4, 1, { run_id: 43 })]), /CI_COVERAGE_JOB_BINDING/u);
  assert.throws(() => inspectCoverageJobs(run, [first, second, merge, job(4, 1, { head_sha: 'b'.repeat(40) })]), /CI_COVERAGE_JOB_BINDING/u);
  assert.deepEqual(inspectCoverageJobs(run, [first, second, merge, fourth]), [1, 1, 2, 1]);
  const merged = job(3, 2, { steps: [{ name: 'Merge Windows coverage', status: 'completed', conclusion: 'success' }] });
  assert.deepEqual(inspectCoverageJobs(run, [first, second, merged, fourth], true), [1, 1, 2, 1]);
  assert.deepEqual(inspectCoverageJobs({ ...run, attempt: 3 }, [first, second, merged, fourth], true), [1, 1, 2, 1]);
  assert.throws(() => inspectCoverageJobs({ ...run, gatesIndex: 4 }, [first, second, merged, fourth], true), /CI_WINDOWS_GATES_REQUIRED/u);
  const gated = job(4, 1, { steps: [{ name: 'Run Windows common gates and coverage', status: 'completed', conclusion: 'success' }] });
  assert.deepEqual(inspectCoverageJobs({ ...run, gatesIndex: 4 }, [first, second, merged, gated], true), [1, 1, 2, 1]);
  assert.throws(() => inspectCoverageJobs(run, [first, second, job(3, 2), fourth], true), /CI_COVERAGE_MERGE_REQUIRED/u);
  assert.throws(() => inspectCoverageJobs({ ...run, attempt: 3 }, [first, second, merged, job(4, 3)], true), /CI_COVERAGE_MERGE_REQUIRED/u);
  const combined = { ...run, index: 4, gatesIndex: 4 };
  const running = { status: 'in_progress', conclusion: null };
  assert.equal(inspectCoverageJobs(combined, [first, second, merged, job(4, 2, running)]), undefined);
  assert.deepEqual(inspectCoverageJobs(combined, [first, second, merged, job(4, 2, { ...running, steps: gated.steps })]), [1, 1, 2, 2]);
  assert.deepEqual(inspectCoverageJobs(combined, [first, second, merged, job(4, 2, { steps: [...gated.steps, ...merged.steps] })], true), [1, 1, 2, 2]);
});

test('Linux merger only accepts its own platform steps and current successful shard attempts', async () => {
  const { inspectCoverageJobs } = await import('../ci-coverage-jobs.mjs');
  const run = { id: '42', revision: binding.commit, attempt: 2, index: 2, count: 2, platform: 'ubuntu-24.04' };
  const job = (index, attempt, step) => ({ name: `ubuntu-24.04 / Node.js 24 / shard ${index}`,
    id: index + 10 * attempt, run_id: 42, head_sha: run.revision, run_attempt: attempt,
    status: 'completed', conclusion: 'success', steps: [{ name: step, status: 'completed', conclusion: 'success' }] });
  const merge = job(2, 1, 'Merge Linux coverage');
  assert.equal(inspectCoverageJobs(run, [job(1, 1), { ...merge, name: 'windows-2025 / Node.js 24 / shard 2' }], true), undefined);
  assert.throws(() => inspectCoverageJobs(run, [job(1, 1), job(2, 1, 'Merge Windows coverage')], true), /CI_COVERAGE_MERGE_REQUIRED/u);
  assert.throws(() => inspectCoverageJobs(run, [job(1, 2), merge], true), /CI_COVERAGE_MERGE_REQUIRED/u);
  assert.deepEqual(inspectCoverageJobs(run, [job(1, 1), merge], true), [1, 1]);
});

test('CI shard arguments reject omitted, zero, duplicate separators and unbounded shard counts', async () => {
  const { parseCoverageShard } = await import('../ci-coverage-shards.mjs');
  assert.deepEqual(parseCoverageShard('1/2'), { index: 1, count: 2 });
  assert.deepEqual(parseCoverageShard('2/2'), { index: 2, count: 2 });
  for (const value of [undefined, '', '0/2', '3/2', '1/1', '1/9', '1/2/3', '01/2', '1.5/2']) {
    assert.throws(() => parseCoverageShard(value), /CI_SHARD_ARGUMENT/u);
  }
});

test('complete CI shard evidence covers each current test file exactly once and remains partial', async () => {
  const { validateCoverageShards } = await import('../ci-coverage-shards.mjs');
  assert.deepEqual(validateCoverageShards([part(2), part(1)], binding, files), { files, passed: 2, skipped: 0 });
});

test('Windows CI merge independently requires every delegated script test exactly once', async () => {
  const { validateCoverageShards } = await import('../ci-coverage-shards.mjs');
  const expectedScripts = ['scripts/tests/first.test.mjs', 'scripts/tests/second.test.mjs'];
  const completed = [part(1), part(2)].map((value, index) => ({ ...value, scriptFiles: [expectedScripts[index]] }));
  assert.deepEqual(validateCoverageShards(completed, binding, files, expectedScripts), { files, passed: 2, skipped: 0 });
  for (const scripts of [undefined, [], [expectedScripts[0]], ['scripts/tests/unexpected.test.mjs']]) {
    const changed = [completed[0], { ...completed[1], scriptFiles: scripts }];
    assert.throws(() => validateCoverageShards(changed, binding, files, expectedScripts), /CI_SHARD_SCRIPT_FILES/u);
  }
  assert.throws(() => validateCoverageShards(completed, binding, files), /CI_SHARD_SCRIPT_FILES/u);
});

test('CI merge reuses unchanged successful shards from earlier attempts of the same run', async () => {
  const { validateCoverageShards } = await import('../ci-coverage-shards.mjs');
  const current = { ...binding, attempt: '2' };
  assert.deepEqual(validateCoverageShards([part(1), part(2)], current, files), { files, passed: 2, skipped: 0 });
  const replaced = { ...part(2), binding: current };
  assert.deepEqual(validateCoverageShards([part(1), replaced], current, files), { files, passed: 2, skipped: 0 });
});

for (const [name, invalid] of [
  ['future attempt', { attempt: '3' }], ['another run', { run: '43' }],
  ['noncanonical attempt', { attempt: '02' }], ['missing attempt', { attempt: null }],
]) test(`CI reuse rejects ${name}`, async () => {
  const { validateCoverageShards } = await import('../ci-coverage-shards.mjs');
  const current = { ...binding, attempt: '2' };
  assert.throws(() => validateCoverageShards([part(1), { ...part(2), binding: { ...current, ...invalid } }], current, files), /CI_SHARD_/u);
});

test('local CI artifacts retain an explicit local binding and cannot mix with hosted runs', async () => {
  const { validateCoverageShards } = await import('../ci-coverage-shards.mjs');
  const local = { ...binding, run: null, attempt: null };
  const parts = [part(1), part(2)].map(value => ({ ...value, binding: local }));
  assert.deepEqual(validateCoverageShards(parts, local, files), { files, passed: 2, skipped: 0 });
  assert.throws(() => validateCoverageShards(parts, binding, files), /CI_SHARD_/u);
});

for (const [name, change] of [
  ['missing shard', parts => parts.pop()],
  ['duplicate shard', parts => { parts[1] = part(1); }],
  ['different source', parts => { parts[1].binding = { ...binding, commit: 'd'.repeat(40) }; }],
  ['different Node patch', parts => { parts[1].binding = { ...binding, node: 'v24.11.2' }; }],
  ['different shard count', parts => { parts[1].shard.count = 3; }],
  ['duplicate test file', parts => { parts[1].files = [...parts[0].files]; }],
  ['missing test file', parts => { parts[1].files = []; }],
  ['unexpected test file', parts => { parts[1].files = ['packages/p/tests/foreign.test.ts']; }],
  ['absolute path', parts => { parts[1].files = ['/outside/test.ts']; }],
  ['escaping path', parts => { parts[1].files = ['../outside/test.ts']; }],
  ['active worker', parts => { parts[1].audit.activeWorkers = 1; }],
  ['failed worker', parts => { parts[1].audit.failed = true; }],
  ['unclosed worker', parts => { parts[1].audit.remainingWorkers = [{ pid: 123 }]; }],
  ['unfinished reservation', parts => { parts[1].audit.finished--; }],
  ['excess worker peak', parts => { parts[1].audit.peakWorkers = 2; }],
  ['excess observed peak', parts => { parts[1].audit.observedPeakWorkers = 3; }],
  ['invalid test count', parts => { parts[1].passed = -1; }],
  ['non-shard receipt', parts => { parts[1].kind = 'full'; }],
  ['invalid blob digest', parts => { parts[1].blobSha256 = ''; }],
]) test(`CI shard merge rejects ${name}`, async () => {
  const { validateCoverageShards } = await import('../ci-coverage-shards.mjs');
  const parts = globalThis.structuredClone([part(1), part(2)]);
  change(parts);
  assert.throws(() => validateCoverageShards(parts, binding, files), /CI_SHARD_/u);
});

test('CI artifacts reject changed blob bytes and never overwrite a previous shard', async t => {
  const { persistCoverageShard, readCoverageShardArtifacts } = await import('../ci-coverage-shards.mjs');
  assert.equal(typeof persistCoverageShard, 'function');
  const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
  const base = await ensureTestTemporaryDirectory(repositoryRoot, resolve(repositoryRoot, 'tmp/ci-shard-tests'));
  const root = await mkdtemp(resolve(base, 'io-')), owned = await lstat(root);
  t.after(async () => {
    const current = await lstat(root);
    if (current.isSymbolicLink() || current.dev !== owned.dev || current.ino !== owned.ino) throw new Error('CI_FIXTURE_IDENTITY_CHANGED');
    await rm(root, { recursive: true, force: true });
  });
  const options = { repositoryRoot, directory: root };
  for (const index of [1, 2]) await persistCoverageShard({ ...options, part: part(index), blob: Buffer.from(`fixture-${index}`) });
  const result = await readCoverageShardArtifacts({ ...options, binding, expectedFiles: files });
  assert.equal(result.expected.passed, 2);
  assert.equal(result.blobs.length, 2);
  await assert.rejects(persistCoverageShard({ ...options, part: part(1), blob: Buffer.from('replacement') }), { code: 'EEXIST' });
  await writeFile(resolve(root, 'part-2-attempt-1/blob.json'), 'changed');
  await assert.rejects(readCoverageShardArtifacts({ ...options, binding, expectedFiles: files }), /CI_SHARD_BLOB/u);
});

test('partial reruns keep earlier bytes and select the newest valid artifact for each shard', async t => {
  const { persistCoverageShard, readCoverageShardArtifacts } = await import('../ci-coverage-shards.mjs');
  const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
  const base = await ensureTestTemporaryDirectory(repositoryRoot, resolve(repositoryRoot, 'tmp/ci-shard-tests'));
  const root = await mkdtemp(resolve(base, 'retry-')), owned = await lstat(root);
  t.after(async () => {
    const current = await lstat(root);
    if (current.isSymbolicLink() || current.dev !== owned.dev || current.ino !== owned.ino) throw new Error('CI_FIXTURE_IDENTITY_CHANGED');
    await rm(root, { recursive: true, force: true });
  });
  const options = { repositoryRoot, directory: root };
  await persistCoverageShard({ ...options, part: part(1), blob: Buffer.from('first') });
  await persistCoverageShard({ ...options, part: part(2), blob: Buffer.from('older') });
  const current = { ...binding, attempt: '2' };
  await persistCoverageShard({ ...options, part: { ...part(2), binding: current }, blob: Buffer.from('newest') });
  const result = await readCoverageShardArtifacts({ ...options, binding: current, expectedFiles: files });
  assert.deepEqual(result.expected, { files, passed: 2, skipped: 0 });
  assert.deepEqual(result.blobs.map(value => value.bytes.toString()).sort(), ['first', 'newest']);
  await readCoverageShardArtifacts({ ...options, binding: current, expectedFiles: files, expectedAttempts: [1, 2] });
  for (const expectedAttempts of [[1, 1], [2, 2], [1, 2, 2]]) {
    await assert.rejects(readCoverageShardArtifacts({ ...options, binding: current, expectedFiles: files, expectedAttempts }), /CI_SHARD_ATTEMPT/u);
  }
  const contents = await Promise.all((await readdir(root)).map(async name => ({ name, bytes: await readFile(resolve(root, name, 'blob.json'), 'utf8') })));
  assert.deepEqual(contents.map(value => value.bytes).sort(), ['first', 'newest', 'older']);
  const previous = contents.find(value => value.bytes === 'older');
  await writeFile(resolve(root, previous.name, 'blob.json'), 'corrupt');
  await assert.rejects(readCoverageShardArtifacts({ ...options, binding: current, expectedFiles: files }), /CI_SHARD_BLOB/u);
});

test('verifies the newest prepared build and checks every shard against its restored bytes', async t => {
  const { restorePreparedCoverageBuild, stagePreparedCoverageBuild } = await import('../ci-coverage-build.mjs');
  const { collectDistDigests } = await import('../check-fingerprint.mjs');
  const { persistCoverageShard, readCoverageShardArtifacts } = await import('../ci-coverage-shards.mjs');
  const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
  const base = await ensureTestTemporaryDirectory(repositoryRoot, resolve(repositoryRoot, 'tmp/ci-shard-tests'));
  const root = await mkdtemp(resolve(base, 'build-')), owned = await lstat(root);
  t.after(async () => {
    const current = await lstat(root);
    if (current.isSymbolicLink() || current.dev !== owned.dev || current.ino !== owned.ino) throw new Error('CI_FIXTURE_IDENTITY_CHANGED');
    await rm(root, { recursive: true, force: true });
  });
  const directory = resolve(root, 'tmp/ci-shards'), producer = resolve(root, 'producer/packages/demo');
  const packageRoot = resolve(root, 'packages/demo'), liveBuild = resolve(packageRoot, 'dist');
  const liveFile = resolve(liveBuild, 'index.js');
  await mkdir(resolve(producer, 'dist'), { recursive: true });
  await mkdir(packageRoot, { recursive: true });
  const original = 'export const bound = true;\n';
  await writeFile(resolve(producer, 'dist/index.js'), original);
  const packages = [{ name: '@fixture/demo', packageRoot }];
  const producingPackages = [{ ...packages[0], packageRoot: producer }];
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const artifact = { repositoryRoot: root, directory };
  const prepared = { repositoryRoot: root, directory: resolve(root, 'tmp/ci-build') };
  const dist = digest(await collectDistDigests(producingPackages));
  const saveShard = (index, attempt) => persistCoverageShard({ ...artifact, blob: Buffer.from(`shard-${index}`),
    part: { ...part(index), binding: { ...binding, dist, attempt } } });
  await saveShard(1, '1');
  await saveShard(2, '2');
  const stage = attempt => stagePreparedCoverageBuild({ ...prepared, packages: producingPackages, binding: { ...binding, dist, attempt } });
  await stage('1');
  await stage('2');
  const latest = resolve(prepared.directory, 'build-attempt-2');
  const stagedFile = resolve(latest, 'build/demo/dist/index.js');
  const restore = () => restorePreparedCoverageBuild({ ...prepared, packages, attempt: '2',
    bind: values => ({ ...binding, attempt: '2', dist: digest(values) }) });
  await writeFile(stagedFile, 'tampered');
  await assert.rejects(restore(), /CI_SHARD_INVALID/u);
  await assert.rejects(lstat(liveBuild), { code: 'ENOENT' });
  await writeFile(stagedFile, original);
  const manifest = resolve(latest, 'manifest.json');
  const originalManifest = await readFile(manifest);
  await unlink(manifest);
  await assert.rejects(restore(), /CI_BUILD_ARTIFACT_INVALID/u);
  await assert.rejects(lstat(liveBuild), { code: 'ENOENT' });
  await writeFile(manifest, originalManifest, { flag: 'wx' });
  await mkdir(liveBuild);
  await writeFile(liveFile, 'existing');
  await assert.rejects(restore(), /CI_BUILD_ARTIFACT_INVALID/u);
  assert.equal(await readFile(liveFile, 'utf8'), 'existing');
  await unlink(liveFile);
  await rmdir(liveBuild);
  await restore();
  const evidence = await readCoverageShardArtifacts({ ...artifact,
    binding: { ...binding, attempt: '2', dist: digest(await collectDistDigests(packages)) }, expectedFiles: files });
  assert.deepEqual(evidence.expected, { files, passed: 2, skipped: 0 });
  assert.equal(await readFile(liveFile, 'utf8'), original);
});

test('an explicit prepared build binds the producer bytes, source, platform and workflow identity before restore', async t => {
  const { stagePreparedCoverageBuild, restorePreparedCoverageBuild } = await import('../ci-coverage-build.mjs');
  const { collectDistDigests } = await import('../check-fingerprint.mjs');
  const workspace = fileURLToPath(new URL('../../', import.meta.url));
  const base = await ensureTestTemporaryDirectory(workspace, resolve(workspace, 'tmp/ci-shard-tests'));
  const root = await mkdtemp(resolve(base, 'prepared-')), owned = await lstat(root);
  t.after(async () => {
    const current = await lstat(root);
    if (current.isSymbolicLink() || current.dev !== owned.dev || current.ino !== owned.ino) throw new Error('CI_FIXTURE_IDENTITY_CHANGED');
    await rm(root, { recursive: true, force: true });
  });
  const directory = resolve(root, 'tmp/ci-build');
  const from = { name: '@fixture/demo', packageRoot: resolve(root, 'producer/packages/demo') };
  const into = { ...from, packageRoot: resolve(root, 'packages/demo') };
  const content = 'export const fixture = true;\n', bindingDigest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
  await mkdir(resolve(from.packageRoot, 'dist'), { recursive: true });
  await mkdir(into.packageRoot, { recursive: true });
  await writeFile(resolve(from.packageRoot, 'dist/index.js'), content);
  const published = { ...binding, platform: 'linux', dist: bindingDigest(await collectDistDigests([from])) };
  await stagePreparedCoverageBuild({ repositoryRoot: root, directory, packages: [from], binding: published });
  const staged = resolve(directory, 'build-attempt-1/build/demo/dist/index.js');
  const restore = (changes = {}) => restorePreparedCoverageBuild({ repositoryRoot: root, directory, packages: [into], attempt: '2',
    bind: async values => ({ ...published, attempt: '2', dist: bindingDigest(values), ...changes }) });
  for (const changes of [{ run: '43' }, { platform: 'win32' }, { source: 'f'.repeat(64) }]) {
    await assert.rejects(restore(changes), /CI_(BUILD_ARTIFACT|SHARD)_INVALID/u);
  }
  await writeFile(staged, 'changed');
  await assert.rejects(restore(), /CI_(BUILD_ARTIFACT|SHARD)_INVALID/u);
  await assert.rejects(lstat(resolve(into.packageRoot, 'dist')), { code: 'ENOENT' });
  await writeFile(staged, content);
  await restore();
  assert.equal(await readFile(resolve(into.packageRoot, 'dist/index.js'), 'utf8'), content);
});
