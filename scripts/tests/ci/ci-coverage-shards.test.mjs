import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureTestTemporaryDirectory } from '../../shared/test-temporary-directory.mjs';

const binding = { commit: 'a'.repeat(40), source: 'b'.repeat(64), node: 'v24.11.1', workers: 1, run: '42', attempt: '1' };
const audit = { limit: 1, activeWorkers: 0, peakWorkers: 1, started: 3, finished: 3,
  failed: false, observedWorkerLimit: 2, observedPeakWorkers: 2, remainingWorkers: [] };
const part = index => ({ schemaVersion: 1, kind: 'ci-coverage-shard', shard: { index, count: 2 }, binding,
  files: [`packages/p/tests/${index}.test.ts`], passed: 1, skipped: 0, blobSha256: 'c'.repeat(64), audit });
const files = [part(1).files[0], part(2).files[0]];

test('Windows coverage waits for the newest sibling result from this run', async () => {
  const { inspectWindowsCoverageJobs } = await import('../../ci/ci-coverage-jobs.mjs');
  const run = { id: '42', revision: binding.commit, attempt: 2, index: 3, count: 4 };
  const job = (index, attempt = 1, overrides = {}) => ({ name: `windows-2025 / Node.js 24 / shard ${index}`,
    id: index + 10 * attempt, run_id: 42, head_sha: run.revision, run_attempt: attempt,
    status: 'completed', conclusion: 'success', ...overrides });
  const first = job(1), second = job(2), merge = job(3, 2, { status: 'in_progress', conclusion: null }), fourth = job(4);
  assert.equal(inspectWindowsCoverageJobs(run, [first, merge, fourth]), undefined);
  assert.equal(inspectWindowsCoverageJobs(run, [first, second, merge, fourth, job(2, 2, { status: 'queued', conclusion: null })]), undefined);
  assert.throws(() => inspectWindowsCoverageJobs(run, [first, second, merge, fourth, job(2, 2, { conclusion: 'failure' })]), /CI_WINDOWS_SHARD_FAILED/u);
  assert.throws(() => inspectWindowsCoverageJobs(run, [first, second, merge, job(4, 1, { run_id: 43 })]), /CI_WINDOWS_JOB_BINDING/u);
  assert.throws(() => inspectWindowsCoverageJobs(run, [first, second, merge, job(4, 1, { head_sha: 'b'.repeat(40) })]), /CI_WINDOWS_JOB_BINDING/u);
  assert.deepEqual(inspectWindowsCoverageJobs(run, [first, second, merge, fourth]), [1, 1, 2, 1]);
  const merged = job(3, 2, { steps: [{ name: 'Merge Windows coverage', status: 'completed', conclusion: 'success' }] });
  assert.deepEqual(inspectWindowsCoverageJobs(run, [first, second, merged, fourth], true), [1, 1, 2, 1]);
  assert.deepEqual(inspectWindowsCoverageJobs({ ...run, attempt: 3 }, [first, second, merged, fourth], true), [1, 1, 2, 1]);
  assert.throws(() => inspectWindowsCoverageJobs(run, [first, second, job(3, 2), fourth], true), /CI_WINDOWS_MERGE_REQUIRED/u);
  assert.throws(() => inspectWindowsCoverageJobs({ ...run, attempt: 3 }, [first, second, merged, job(4, 3)], true), /CI_WINDOWS_MERGE_REQUIRED/u);
});

test('Windows waits for the latest successful Linux build export', async () => {
  const { inspectLinuxCoverageBuild } = await import('../../ci/ci-coverage-jobs.mjs');
  const run = { id: '42', revision: binding.commit, attempt: 2 };
  const producer = (attempt, overrides = {}) => ({
    name: 'ubuntu-24.04 / Node.js 24 / shared coverage build',
    id: 10 + attempt, run_id: 42, head_sha: run.revision, run_attempt: attempt,
    status: 'completed', conclusion: 'success',
    steps: [{ name: 'Upload prepared coverage build', status: 'completed', conclusion: 'success' }], ...overrides,
  });
  const previous = producer(1), current = producer(2);
  assert.equal(inspectLinuxCoverageBuild?.(run, [previous, current]), 2);
  assert.equal(inspectLinuxCoverageBuild(run, [previous, producer(2, { status: 'in_progress', conclusion: null })]), undefined);
  assert.equal(inspectLinuxCoverageBuild(run, [previous]), 1);
  assert.throws(() => inspectLinuxCoverageBuild(run, [previous, producer(2, { conclusion: 'failure' })]), /CI_LINUX_BUILD_FAILED/u);
  assert.throws(() => inspectLinuxCoverageBuild(run, [previous, producer(2, { steps: [] })]), /CI_LINUX_BUILD_FAILED/u);
  assert.throws(() => inspectLinuxCoverageBuild(run, [producer(2, { head_sha: 'f'.repeat(40) })]), /CI_WINDOWS_JOB_BINDING/u);
});

test('Linux merge uses only the newest successful sibling and verifies the current merge', async () => {
  const { inspectLinuxCoverageJobs } = await import('../../ci/ci-coverage-jobs.mjs');
  const run = { id: '42', revision: binding.commit, attempt: 2, index: 2, count: 2 };
  const job = (index, attempt, extra = {}) => ({ name: `ubuntu-24.04 / Node.js 24 / shard ${index}`,
    id: 10 * attempt + index, run_id: 42, head_sha: run.revision, run_attempt: attempt,
    status: 'completed', conclusion: 'success', ...extra });
  const old = job(1, 1), current = job(2, 2, { status: 'in_progress', conclusion: null });
  assert.deepEqual(inspectLinuxCoverageJobs?.(run, [old, current]), [1, 2]);
  assert.equal(inspectLinuxCoverageJobs(run, [old, job(1, 2, { status: 'queued' }), current]), undefined);
  assert.throws(() => inspectLinuxCoverageJobs(run, [old, job(1, 2, { conclusion: 'failure' }), current]), /CI_LINUX_SHARD_FAILED/u);
  const merge = job(2, 2, { steps: [{ name: 'Merge Linux coverage', status: 'completed', conclusion: 'success' }] });
  assert.deepEqual(inspectLinuxCoverageJobs(run, [job(1, 2), merge], true), [2, 2]);
  assert.throws(() => inspectLinuxCoverageJobs(run, [job(1, 2), { ...merge, run_attempt: 1 }], true), /CI_LINUX_MERGE_REQUIRED/u);
  const fromBuild = (shard, attempt) => ({ ...shard, steps: [...(shard.steps ?? []),
    { name: `Download prepared Linux build (attempt ${attempt})`, status: 'completed', conclusion: 'success' }] });
  assert.throws(() => inspectLinuxCoverageJobs(run, [fromBuild(job(1, 2), 1), fromBuild(merge, 2)], true, 2), /CI_LINUX_BUILD_REQUIRED:.*shard 1/u);
  assert.deepEqual(inspectLinuxCoverageJobs(run, [fromBuild(job(1, 2), 2), fromBuild(merge, 2)], true, 2), [2, 2]);
});

test('Complete CI binds Windows checks and both script suites to the latest Linux build, even after a partial rerun', async () => {
  const { requireLatestLinuxBuild } = await import('../../ci/ci-coverage-jobs.mjs');
  const run = { id: '42', revision: binding.commit, attempt: 3, count: 2 };
  const completed = (name, attempt, step) => ({ name, id: 40 + attempt, run_id: 42, head_sha: run.revision,
    run_attempt: attempt, status: 'completed', conclusion: 'success',
    steps: [{ name: step, status: 'completed', conclusion: 'success' }] });
  const linux = completed('ubuntu-24.04 / Node.js 24 / shared coverage build', 2, 'Upload prepared coverage build');
  const gates = completed('windows-2025 / Node.js 24 / common gates', 3, 'Download prepared Linux build (attempt 2)');
  const shard = (index, sourceAttempt) => completed(`windows-2025 / Node.js 24 / shard ${index}`, 3,
    `Download prepared Linux build (attempt ${sourceAttempt})`);
  assert.throws(() => requireLatestLinuxBuild(run, [linux, gates, shard(1, 1), shard(2, 2)]),
    /CI_WINDOWS_BUILD_REQUIRED:.*shard 1/u);
  const staleGates = completed('windows-2025 / Node.js 24 / common gates', 1, 'Download prepared Linux build (attempt 1)');
  assert.throws(() => requireLatestLinuxBuild(run, [linux, staleGates, shard(1, 2), shard(2, 2)]),
    /CI_WINDOWS_BUILD_REQUIRED:.*common gates/u);
  const otherJobs = [linux, gates, shard(1, 2), shard(2, 2)];
  const consumerName = 'windows-2025 / Node.js 24 / native build and consumers';
  const consumers = completed(consumerName, 3, 'Download prepared Linux build (attempt 2)');
  const verified = { name: 'Verify native Windows build and remaining consumers', status: 'completed', conclusion: 'success' };
  assert.throws(() => requireLatestLinuxBuild(run, otherJobs), /CI_WINDOWS_BUILD_REQUIRED:.*native build and consumers/u);
  assert.throws(() => requireLatestLinuxBuild(run, [...otherJobs, { ...consumers, steps: [...consumers.steps,
    { ...verified, conclusion: 'skipped' }] }]), /CI_WINDOWS_CONSUMER_REQUIRED/u);
  const staleConsumer = completed(consumerName, 1, 'Download prepared Linux build (attempt 1)');
  staleConsumer.steps.push(verified);
  assert.throws(() => requireLatestLinuxBuild(run, [...otherJobs, staleConsumer]), /CI_WINDOWS_BUILD_REQUIRED:.*native build and consumers/u);
  const verifiedConsumer = { ...consumers, steps: [...consumers.steps, verified] };
  const step = name => ({ name, status: 'completed', conclusion: 'success' });
  const types = completed('windows-2025 / Node.js 24 / native build and types', 3, 'Download prepared Linux build (attempt 2)');
  const compare = step('Compare native Windows build before typecheck');
  const typecheck = step('Typecheck the verified Windows build');
  const checkedTypes = { ...types, steps: [...types.steps, compare, typecheck] };
  const verifyTypes = (...attempts) => requireLatestLinuxBuild(run, [...otherJobs, verifiedConsumer, ...attempts]);
  const buildError = /CI_WINDOWS_BUILD_REQUIRED:.*native build and types/u;
  assert.throws(() => verifyTypes(), buildError);
  assert.throws(() => verifyTypes({ ...types, steps: [...staleGates.steps, compare, typecheck] }), buildError);
  assert.throws(() => verifyTypes({ ...checkedTypes, run_attempt: 2 }, { ...types, conclusion: 'failure' }), buildError);
  for (const skipped of [compare, typecheck]) {
    const steps = checkedTypes.steps.map(item => item === skipped ? { ...item, conclusion: 'skipped' } : item);
    assert.throws(() => verifyTypes({ ...types, steps }), /CI_WINDOWS_TYPECHECK_REQUIRED/u);
  }
  const withTypes = [...otherJobs, verifiedConsumer, checkedTypes];
  const lint = completed('windows-2025 / Node.js 24 / lint', 3, 'Download prepared Linux build (attempt 2)');
  const restoreLint = step('Restore Linux build for Windows lint'), lintStep = step('Run required Windows lint');
  const linted = { ...lint, steps: [...lint.steps, restoreLint, lintStep] };
  const checkLint = (...attempts) => requireLatestLinuxBuild(run, [...withTypes, ...attempts]);
  assert.throws(() => checkLint(), /CI_WINDOWS_BUILD_REQUIRED:.*lint/u);
  assert.throws(() => checkLint({ ...lint, steps: [...staleGates.steps, restoreLint, lintStep] }), /CI_WINDOWS_BUILD_REQUIRED:.*lint/u);
  assert.throws(() => checkLint({ ...linted, run_attempt: 2 }, { ...lint, conclusion: 'failure' }), /CI_WINDOWS_BUILD_REQUIRED:.*lint/u);
  for (const skipped of [restoreLint, lintStep]) {
    const steps = linted.steps.map(item => item === skipped ? { ...item, conclusion: 'skipped' } : item);
    assert.throws(() => checkLint({ ...lint, steps }), /CI_WINDOWS_LINT_REQUIRED/u);
  }
  const jobs = [...withTypes, linted];
  const suites = [['windows-2025', 'Windows'], ['ubuntu-24.04', 'Linux']].map(([runner, platform]) => {
    const job = completed(`${runner} / Node.js 24 / script tests`, 2, 'Download prepared Linux build (attempt 2)');
    return { ...job, steps: [...job.steps, step(`Restore Linux build for ${platform} scripts`), step(`Run required ${platform} script tests`)] };
  });
  assert.equal(requireLatestLinuxBuild(run, [...jobs, ...suites]), 2);
  for (const [index, successful] of suites.entries()) {
    const others = suites.filter(job => job !== successful);
    const verify = (...attempts) => requireLatestLinuxBuild(run, [...jobs, ...others, ...attempts]);
    const [download, restore, suite] = successful.steps;
    const buildError = index === 0 ? /CI_WINDOWS_BUILD_REQUIRED:.*script tests/u : /CI_LINUX_BUILD_REQUIRED:.*script tests/u;
    const scriptError = index === 0 ? /CI_WINDOWS_SCRIPTS_REQUIRED/u : /CI_LINUX_SCRIPTS_REQUIRED/u;
    assert.throws(() => verify(), buildError);
    assert.throws(() => verify({ ...successful, steps: [...staleGates.steps, restore, suite] }), buildError);
    assert.throws(() => verify({ ...successful, steps: [download, suite] }), buildError);
    assert.throws(() => verify({ ...successful, steps: [download, restore] }), scriptError);
    for (const conclusion of ['failure', 'skipped', 'cancelled']) {
      assert.throws(() => verify({ ...successful, steps: [download, { ...restore, conclusion }, suite] }), buildError);
      assert.throws(() => verify({ ...successful, steps: [download, restore, { ...suite, conclusion }] }), scriptError);
      assert.throws(() => verify(successful, { ...successful, run_attempt: 3, id: 53, conclusion }), buildError);
    }
  }
});

test('CI shard arguments reject omitted, zero, duplicate separators and unbounded shard counts', async () => {
  const { parseCoverageShard } = await import('../../ci/ci-coverage-shards.mjs');
  assert.deepEqual(parseCoverageShard('1/2'), { index: 1, count: 2 });
  assert.deepEqual(parseCoverageShard('2/2'), { index: 2, count: 2 });
  for (const value of [undefined, '', '0/2', '3/2', '1/1', '1/9', '1/2/3', '01/2', '1.5/2']) {
    assert.throws(() => parseCoverageShard(value), /CI_SHARD_ARGUMENT/u);
  }
});

test('complete CI shard evidence covers each current test file exactly once and remains partial', async () => {
  const { validateCoverageShards } = await import('../../ci/ci-coverage-shards.mjs');
  assert.deepEqual(validateCoverageShards([part(2), part(1)], binding, files), { files, passed: 2, skipped: 0 });
});

test('CI merge reuses unchanged successful shards from earlier attempts of the same run', async () => {
  const { validateCoverageShards } = await import('../../ci/ci-coverage-shards.mjs');
  const current = { ...binding, attempt: '2' };
  assert.deepEqual(validateCoverageShards([part(1), part(2)], current, files), { files, passed: 2, skipped: 0 });
  const replaced = { ...part(2), binding: current };
  assert.deepEqual(validateCoverageShards([part(1), replaced], current, files), { files, passed: 2, skipped: 0 });
});

for (const [name, invalid] of [
  ['future attempt', { attempt: '3' }], ['another run', { run: '43' }],
  ['noncanonical attempt', { attempt: '02' }], ['missing attempt', { attempt: null }],
]) test(`CI reuse rejects ${name}`, async () => {
  const { validateCoverageShards } = await import('../../ci/ci-coverage-shards.mjs');
  const current = { ...binding, attempt: '2' };
  assert.throws(() => validateCoverageShards([part(1), { ...part(2), binding: { ...current, ...invalid } }], current, files), /CI_SHARD_/u);
});

test('local CI artifacts retain an explicit local binding and cannot mix with hosted runs', async () => {
  const { validateCoverageShards } = await import('../../ci/ci-coverage-shards.mjs');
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
  const { validateCoverageShards } = await import('../../ci/ci-coverage-shards.mjs');
  const parts = globalThis.structuredClone([part(1), part(2)]);
  change(parts);
  assert.throws(() => validateCoverageShards(parts, binding, files), /CI_SHARD_/u);
});

test('CI artifacts reject changed blob bytes and never overwrite a previous shard', async t => {
  const { persistCoverageShard, readCoverageShardArtifacts } = await import('../../ci/ci-coverage-shards.mjs');
  assert.equal(typeof persistCoverageShard, 'function');
  const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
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
  const { persistCoverageShard, readCoverageShardArtifacts } = await import('../../ci/ci-coverage-shards.mjs');
  const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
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
  const { restorePreparedCoverageBuild, stagePreparedCoverageBuild } = await import('../../ci/ci-coverage-build.mjs');
  const { collectDistDigests } = await import('../../check/check-fingerprint.mjs');
  const { persistCoverageShard, readCoverageShardArtifacts } = await import('../../ci/ci-coverage-shards.mjs');
  const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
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
  const { stagePreparedCoverageBuild, restorePreparedCoverageBuild, comparePreparedLinuxBuild } = await import('../../ci/ci-coverage-build.mjs');
  const { collectDistDigests } = await import('../../check/check-fingerprint.mjs');
  const workspace = fileURLToPath(new URL('../../../', import.meta.url));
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
  const published = { ...binding, platform: 'linux', architecture: 'x64', repositoryRoot: '/fixture/producer',
    workers: 2, dist: bindingDigest(await collectDistDigests([from])) };
  await stagePreparedCoverageBuild({ repositoryRoot: root, directory, packages: [from], binding: published });
  const staged = resolve(directory, 'build-attempt-1/build/demo/dist/index.js');
  const restore = (changes = {}, linuxBuildAttempt = '1') => restorePreparedCoverageBuild({
    repositoryRoot: root, directory, packages: [into], attempt: '2', linuxBuildAttempt,
    bind: async values => ({ ...published, attempt: '2', dist: bindingDigest(values), ...changes }) });
  for (const changes of [{ run: '43' }, { platform: 'win32' }, { source: 'f'.repeat(64) }]) {
    await assert.rejects(restore(changes), /CI_(BUILD_ARTIFACT|SHARD)_INVALID/u);
  }
  await assert.rejects(restore({}, '2'), /CI_BUILD_ARTIFACT_INVALID/u);
  await writeFile(staged, 'changed');
  await assert.rejects(restore(), /CI_(BUILD_ARTIFACT|SHARD)_INVALID/u);
  await assert.rejects(lstat(resolve(into.packageRoot, 'dist')), { code: 'ENOENT' });
  await writeFile(staged, content);
  await restore();
  assert.equal(await readFile(resolve(into.packageRoot, 'dist/index.js'), 'utf8'), content);

  await unlink(resolve(into.packageRoot, 'dist/index.js'));
  await rmdir(resolve(into.packageRoot, 'dist'));
  await stagePreparedCoverageBuild({ repositoryRoot: root, directory, packages: [from], binding: { ...published, attempt: '2' } });
  const windows = { ...published, platform: 'win32', workers: 4, repositoryRoot: root, attempt: '2' };
  const portable = { repositoryRoot: root, directory, packages: [into], attempt: '2',
    bind: values => ({ ...windows, dist: bindingDigest(values) }), linuxBuildAttempt: '2', portable: true };
  await restorePreparedCoverageBuild(portable);
  assert.equal(await readFile(resolve(into.packageRoot, 'dist/index.js'), 'utf8'), content);
  assert.equal(await comparePreparedLinuxBuild({ ...portable, binding: windows }), undefined);
  for (const mismatch of [{ commit: 'd'.repeat(40) }, { source: 'd'.repeat(64) }, { dist: 'd'.repeat(64) }]) {
    await assert.rejects(comparePreparedLinuxBuild({ ...portable, binding: { ...windows, ...mismatch } }), /CI_SHARD_INVALID/u);
  }
  await assert.rejects(comparePreparedLinuxBuild({ ...portable, linuxBuildAttempt: '1', binding: windows }), /CI_BUILD_ARTIFACT_INVALID/u);

  await unlink(resolve(into.packageRoot, 'dist/index.js'));
  await rmdir(resolve(into.packageRoot, 'dist'));
  await stagePreparedCoverageBuild({ repositoryRoot: root, directory, packages: [from], binding: { ...published, attempt: '3' } });
  const build = resolve(directory, 'build-attempt-3/build/demo/dist');
  await assert.rejects(restorePreparedCoverageBuild({ ...portable, attempt: '3', linuxBuildAttempt: '2' }), /CI_BUILD_ARTIFACT_INVALID/u);
  const planned = { ...portable, attempt: '3', linuxBuildAttempt: '3' };
  await writeFile(resolve(build, 'native.node'), 'platform-specific');
  await assert.rejects(restorePreparedCoverageBuild(planned), /CI_BUILD_ARTIFACT_INVALID/u);
  await unlink(resolve(build, 'native.node'));
  for (const mismatch of [{ architecture: 'arm64' }, { run: '43' }, { source: 'd'.repeat(64) }]) {
    await assert.rejects(restorePreparedCoverageBuild({ ...planned,
      bind: values => ({ ...windows, attempt: '3', dist: bindingDigest(values), ...mismatch }),
    }), /CI_(BUILD_ARTIFACT|SHARD)_INVALID/u);
  }
  await assert.rejects(lstat(resolve(into.packageRoot, 'dist')), { code: 'ENOENT' });
});
