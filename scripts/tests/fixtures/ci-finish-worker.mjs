import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { Buffer } from 'node:buffer';
import * as fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';

// 仅组件边界：所有文件写入、命令和监督器均不可透传；外层正式context监督本worker。
const phase = process.argv[2], controller = new globalThis.AbortController();
const hostedWindows = phase === 'coverage-only-windows';
const linuxGates = phase.endsWith('linux-gates');
if (linuxGates) {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  Object.assign(process.env, { GITHUB_ACTIONS: 'true', FORGE_CHECK_TEST_WORKERS: '1',
    RUNNER_ENVIRONMENT: phase === 'linux-gates' ? 'github-hosted' : 'self-hosted' });
}
if (hostedWindows || phase === 'windows-remainder') {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  Object.assign(process.env, { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted',
    FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS: '1', FORGE_CHECK_TEST_WORKERS: hostedWindows ? '4' : '1',
    FORGE_CI_LINUX_BUILD_ATTEMPT: '1' });
}
const reason = new Error('late cancellation'), primary = phase.endsWith('-falsy') ? 0 : new Error('merge failed'), cleanup = new Error('audit failed');
const root = process.env.FORGE_CHECK_JOB_TEMP;
if (!root) throw new Error('owned test root required');
const module = (name, namedExports) => mock.module(new URL(`../../${name}`, import.meta.url).href, { namedExports });
await module('check/check-fingerprint.mjs', { collectWorkspaceFingerprint: async () => ({ files: {}, environmentDigest: 'fixture' }), collectDistDigests: async () => ({}) });
await module('packages/workspace-packages.mjs', { discoverWorkspacePackageModel: async () => ({ packages: [] }) });
let finalized = 0;
const context = { root, budget: { limit: hostedWindows ? 4 : 1 }, run: async () => { throw primary; },
  finalize: async () => {
    finalized++;
    if (phase.startsWith('own-') || phase.startsWith('coverage-failure')) throw cleanup;
    if (phase !== 'coverage-before-write' && !hostedWindows) controller.abort(reason);
  } };
await module('testing/test-run-context.mjs', { createTestRunContext: async () => context });
await mock.module('node:child_process', { namedExports: { spawnSync: () => ({ status: 0, stdout: 'a'.repeat(40) }) } });
const deniedFs = Object.fromEntries(Object.entries(fs).filter(([key]) => key !== 'default').map(([key, value]) =>
  [key, typeof value === 'function' ? () => { throw new Error(`unexpected fs operation: ${key}`); } : value]));
const fakeFs = { ...deniedFs,
  lstat: async path => {
    assert.ok(String(path).replaceAll('\\', '/').endsWith('/tmp/ci-shards/fixture-part-1'));
    throw Object.assign(new Error('absent'), { code: 'ENOENT' });
  },
  readFile: async path => {
    if (String(path).replaceAll('\\', '/').endsWith('/node_modules/vitest/package.json')) return '{"version":"4.1.9"}';
    if (resolve(path) === resolve(root, 'summary.json')) {
      if (['before-write', 'coverage-before-write'].includes(phase)) controller.abort(reason);
      return '{}';
    }
    assert.equal(resolve(path), resolve(root, 'blob.json')); return Buffer.from('fixture blob');
  },
  mkdir: async path => { assert.equal(resolve(path), resolve(root, 'blobs')); },
};
await mock.module('node:fs/promises', { namedExports: fakeFs, defaultExport: fakeFs });

if (phase === 'windows-remainder') {
  let compare, consumers, types;
  await module('ci/ci-coverage-build.mjs', { comparePreparedLinuxBuild: () => compare(),
    stagePreparedCoverageBuild: assert.fail, restorePreparedCoverageBuild: assert.fail });
  await module('packages/package-consumer-runner.mjs', { verifyLocalPackages: options => {
    assert.equal(options.consumerSmokePartition, 'remaining');
    return consumers();
  } });
  await module('check/check-full.mjs', { runFullCheck: assert.fail, runPnpmScript: name => {
    assert.equal(name, 'typecheck:built');
    return types();
  } });
  const { runCiCheck } = await import('../../ci/check-ci.mjs');
  const run = () => runCiCheck(['--windows-consumer-remainder', root], controller.signal);
  compare = async () => { throw primary; };
  consumers = types = assert.fail;
  await assert.rejects(run(), error => error === primary);
  for (const failure of ['none', 'consumers', 'types', 'both']) {
    const calls = [], started = Promise.withResolvers(), release = Promise.withResolvers();
    compare = async () => { await setImmediate(); calls.push('compared'); };
    consumers = async () => {
      calls.push('consumers'); started.resolve();
      if (failure === 'consumers' || failure === 'both') throw primary;
      await release.promise;
    };
    types = async () => {
      calls.push('types'); started.resolve();
      if (failure === 'types') throw primary;
      await release.promise;
      if (failure === 'both') throw cleanup;
    };
    let settled = false;
    const result = run().then(() => ({ ok: true }), error => ({ ok: false, error })).finally(() => { settled = true; });
    try {
      await Promise.race([started.promise, result]); await setImmediate();
      assert.equal(calls[0], 'compared');
      assert.deepEqual(calls.slice(1).sort(), ['consumers', 'types']);
      assert.equal(settled, false);
    } finally { release.resolve(); await result; }
    const { ok, error } = await result;
    assert.equal(ok, failure === 'none');
    if (failure === 'both') assert.ok(error instanceof AggregateError && error.errors.includes(primary) && error.errors.includes(cleanup));
    else if (!ok) assert.equal(error, primary);
  }
  compare = async () => controller.abort(reason);
  consumers = types = assert.fail;
  await assert.rejects(run(), error => error === reason);
} else if (phase.startsWith('own-')) {
  const { mergeWorkspaceCoverage, runWorkspaceCoverageBatch } = await import('../../coverage/run-workspace-coverage-batch.mjs');
  const operation = phase.startsWith('own-batch') ? runWorkspaceCoverageBatch({ shard: '1/2' }) : mergeWorkspaceCoverage({ blobsDirectory: root });
  await assert.rejects(operation, error =>
    error instanceof AggregateError && error.errors.includes(primary) && error.errors.includes(cleanup) && error.cause === primary);
} else {
  if (hostedWindows) await module('testing/run-script-tests.mjs', {
    runScriptTestSuite: async () => { throw new Error('coverage-only must not repeat the Windows script gate'); },
  });
  await module('check/check-full.mjs', { runFullCheck: async options => {
    assert.equal(phase.startsWith('coverage-'), false, 'coverage-only must not repeat common gates');
    if (linuxGates) {
      assert.equal(options.overlapConsumerStaticChecks, phase === 'linux-gates');
      assert.equal(options.coverage, false);
      assert.equal(options.consumerSmokePartition, undefined);
      assert.equal(options.scriptTests, undefined);
      assert.equal(options.checkTypes, undefined);
      controller.abort(reason);
      return;
    }
    await options.coverage({ context, packages: [] });
  } });
  await module('coverage/run-workspace-coverage-batch.mjs', {
    runWorkspaceCoverageBatch: async () => {
      if (phase.startsWith('coverage-failure')) throw primary;
      return { blobPath: `${root}/blob.json`, result: { testResults: [], numPassedTests: 0, numPendingTests: 0 } };
    },
    mergeWorkspaceCoverage: async () => {},
  });
  let persisted = 0;
  await module('ci/ci-coverage-shards.mjs', { parseCoverageShard: () => ({ index: 1, count: 2 }),
    assertCoverageBinding: () => { throw new Error('unexpected prepared build validation'); },
    coverageShardDirectoryName: (index, attempt) => {
      assert.equal(index, 1); assert.equal(attempt, process.env.GITHUB_RUN_ATTEMPT ?? null); return 'fixture-part-1';
    },
    persistCoverageShard: async value => {
      if (hostedWindows) assert.equal(value.part.scriptFiles, undefined);
      persisted++;
      await Promise.resolve(); controller.abort(reason);
    },
    readCoverageShardArtifacts: async () => ({ expected: {}, blobs: [] }),
  });
  const { runCiCheck } = await import('../../ci/check-ci.mjs');
  const args = linuxGates ? ['--gates'] : phase.startsWith('coverage-') ? ['--coverage-shard', '1/2']
    : ['shard', 'before-write'].includes(phase) ? ['--shard', '1/2'] : ['--merge', root];
  await assert.rejects(runCiCheck(args, controller.signal), error => phase.startsWith('coverage-failure')
    ? error instanceof AggregateError && error.errors.includes(primary) && error.errors.includes(cleanup) && error.cause === primary
    : error === reason);
  if (phase.startsWith('coverage-')) assert.equal(finalized, 1);
  if (['before-write', 'coverage-before-write'].includes(phase) || phase.startsWith('coverage-failure')) assert.equal(persisted, 0);
}
