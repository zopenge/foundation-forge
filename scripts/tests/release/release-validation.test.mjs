import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { checkReleaseEvidence, releaseScope } from '../../release/release-validation.mjs';
import { inspectReleaseCoverageJobs } from '../../ci/ci-coverage-jobs.mjs';
import { ciWorkerLimit } from '../../ci/check-ci.mjs';

test('真实发布入口在执行前拒绝非托管主机，准备和合并均能结束模块加载', () => {
  for (const args of [['--prepare-release'], []]) {
    const cli = fileURLToPath(new URL('../../check/check-full.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, ...args], {
      env: { ...process.env, FORGE_RELEASE_SHARDS: '2', RUNNER_ENVIRONMENT: 'fixture' },
      encoding: 'utf8', windowsHide: true, timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /RELEASE_CHECK_SCOPE/u);
    assert.doesNotMatch(result.stdout, /pack:check/u);
  }
});

test('Release 只接收同次成功上传的两个只读分片，禁止跨尝试拼接', () => {
  const run = { id: '99', revision: 'a'.repeat(40), attempt: 2, count: 2 };
  const jobs = [1, 2].map(id => ({ id, name: 'Release coverage ' + id, head_sha: run.revision, run_id: 99,
    run_attempt: 2, status: 'completed', conclusion: 'success',
    steps: [{ name: 'Upload Release coverage', status: 'completed', conclusion: 'success' }] }));
  assert.deepEqual(inspectReleaseCoverageJobs(run, jobs), [2, 2]);
  assert.equal(inspectReleaseCoverageJobs(run, [jobs[0]]), undefined);
  const change = options => inspectReleaseCoverageJobs(run, [jobs[0], { ...jobs[1], ...options }]);
  assert.equal(change({ run_attempt: 1 }), undefined);
  for (const invalid of [{ steps: [] }, { conclusion: 'skipped' }, { conclusion: 'failure' },
    { head_sha: 'b'.repeat(40) }, { run_id: 100 }]) assert.throws(() => change(invalid), /RELEASE_COVERAGE/u);
});

test('发布分片不能改变普通 CI 预算，公共验收不能脱离发布环境或容忍输入漂移', () => {
  const env = { GITHUB_RUN_ID: '10', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'a'.repeat(40),
    GITHUB_WORKFLOW: 'Release', GITHUB_JOB: 'release', FORGE_CHECK_TEST_WORKERS: '4', FORGE_RELEASE_SHARDS: '2',
    GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  const scope = releaseScope(env, 'linux');
  for (const key of Object.keys(env)) assert.throws(() => releaseScope({ ...env, [key]: undefined }, 'linux'), /RELEASE_CHECK_SCOPE/u);
  assert.throws(() => releaseScope(env, 'win32'), /RELEASE_CHECK_SCOPE/u);
  const options = { workers: 4, platform: 'linux', hosted: true, release: true };
  for (const kind of ['coverage-shard', 'merge']) {
    assert.equal(ciWorkerLimit(kind, options), 4);
    assert.throws(() => ciWorkerLimit(kind, { ...options, release: false }), /CI_WORKER_BUDGET/u);
  }
  assert.throws(() => ciWorkerLimit('gates', options), /CI_WORKER_BUDGET/u);
  const current = { scope, fingerprint: { file: 1 }, dist: { a: 2 }, tarballs: { b: 3 } };
  checkReleaseEvidence(current, globalThis.structuredClone(current));
  for (const key of Object.keys(current))
    assert.throws(() => checkReleaseEvidence(current, { ...current, [key]: {} }), /RELEASE_CHECK_INPUT_CHANGED/u);
});

test('Release 只读作业不持有发布环境或令牌，公共验收先于等待和合并', async () => {
  const workflow = parse(await readFile(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const coverage = workflow.jobs['release-coverage'], main = workflow.jobs.release;
  assert.deepEqual(coverage.permissions, { contents: 'read' });
  assert.deepEqual(coverage.strategy.matrix.index, [1, 2]);
  assert.equal(coverage.if, main.if);
  assert.equal(coverage.environment, undefined);
  assert.equal(coverage['runs-on'], main['runs-on']);
  assert.equal(coverage.steps[0].with['persist-credentials'], false);
  assert.doesNotMatch(JSON.stringify(coverage), /secrets\.|id-token|github.token|publish-if-needed/u);
  assert.equal(coverage.steps.at(-1).with.name, 'release-coverage-${{ matrix.index }}-${{ github.run_attempt }}');
  const steps = main.steps, gate = steps.findIndex(step => step.run === 'pnpm run check:full:run --prepare-release');
  assert.ok(gate > 0);
  assert.match(steps[gate + 1].run, /wait-release/u);
  assert.equal(steps[gate + 2].with.pattern, 'release-coverage-*-${{ github.run_attempt }}');
  assert.ok(steps.findIndex(step => step.name === 'Validate release without publishing') > gate + 2);
});
