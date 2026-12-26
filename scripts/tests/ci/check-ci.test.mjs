import assert from 'node:assert/strict';
import test from 'node:test';

test('CI entry explicitly distinguishes partial shards from report merging', async () => {
  const { parseCiCheckArguments } = await import('../../ci/check-ci.mjs');
  assert.deepEqual(parseCiCheckArguments(['--shard', '1/2']), { kind: 'shard', shard: '1/2' });
  assert.deepEqual(parseCiCheckArguments(['--merge', 'tmp/ci-shards']), { kind: 'merge', directory: 'tmp/ci-shards' });
  assert.deepEqual(parseCiCheckArguments(['--stage-build', 'tmp/ci-build']), { kind: 'stage-build', directory: 'tmp/ci-build' });
  assert.deepEqual(parseCiCheckArguments(['--restore-build', 'tmp/ci-build']), { kind: 'restore-build', directory: 'tmp/ci-build' });
  assert.deepEqual(parseCiCheckArguments(['--restore-linux-build', 'tmp/ci-build']), { kind: 'restore-linux-build', directory: 'tmp/ci-build' });
  for (const args of [[], ['--full'], ['--shard'], ['--shard', '0/2'], ['--merge'],
    ['--merge', '--shard'], ['--shard', '1/2', '--full']]) assert.throws(() => parseCiCheckArguments(args), /CI_/u);
});

test('CI can run common gates once and explicitly partial coverage on independent workers', async () => {
  const { parseCiCheckArguments } = await import('../../ci/check-ci.mjs');
  assert.deepEqual(parseCiCheckArguments(['--gates']), { kind: 'gates' });
  assert.deepEqual(parseCiCheckArguments(['--gates-from-linux', 'tmp/ci-build']), { kind: 'gates-from-linux', directory: 'tmp/ci-build' });
  assert.deepEqual(parseCiCheckArguments(['--windows-consumer-remainder', 'tmp/ci-build']),
    { kind: 'windows-consumer-remainder', directory: 'tmp/ci-build' });
  assert.deepEqual(parseCiCheckArguments(['--compare-windows-build', 'tmp/ci-build']),
    { kind: 'compare-windows-build', directory: 'tmp/ci-build' });
  assert.deepEqual(parseCiCheckArguments(['--coverage-shard', '3/8']), { kind: 'coverage-shard', shard: '3/8' });
  for (const args of [['--gates', 'extra'], ['--windows-consumer-remainder'], ['--windows-consumer-remainder', '--extra'],
    ['--windows-consumer-remainder', 'tmp/ci-build', 'extra'],
    ['--compare-windows-build'], ['--compare-windows-build', '--extra'], ['--compare-windows-build', 'tmp/ci-build', 'extra'],
    ['--coverage-shard'], ['--coverage-shard', '9/8']])
    assert.throws(() => parseCiCheckArguments(args), /CI_/u);
});

test('the two-worker budget belongs only to hosted coverage and its build evidence', async () => {
  const { ciWorkerLimit } = await import('../../ci/check-ci.mjs');
  const hostedLinux = { hosted: true, platform: 'linux', workers: 2 };
  assert.equal(ciWorkerLimit('restore-linux-build', { ...hostedLinux, platform: 'win32', workers: 4 }), 4);
  assert.throws(() => ciWorkerLimit('restore-linux-build', hostedLinux), /CI_WORKER_BUDGET/u);
  assert.equal(ciWorkerLimit('gates-from-linux', { ...hostedLinux, platform: 'win32', workers: 1 }), 1);
  assert.throws(() => ciWorkerLimit('gates-from-linux', { ...hostedLinux, platform: 'win32', workers: 4 }), /CI_WORKER_BUDGET/u);
  for (const kind of ['windows-consumer-remainder', 'compare-windows-build']) {
    const windows = { hosted: true, platform: 'win32', workers: 1 };
    assert.equal(ciWorkerLimit(kind, windows), 1);
    assert.throws(() => ciWorkerLimit(kind, { ...windows, hosted: false }), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...windows, workers: 4 }), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, workers: 1 }), /CI_WORKER_BUDGET/u);
  }
  for (const kind of ['coverage-shard', 'stage-build', 'restore-build', 'merge']) {
    assert.equal(ciWorkerLimit(kind, hostedLinux), 2);
    assert.equal(ciWorkerLimit(kind, { ...hostedLinux, platform: 'win32' }), 2);
    assert.equal(ciWorkerLimit(kind, { ...hostedLinux, platform: 'win32', workers: 4 }), 4);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, platform: 'win32', workers: 4, hosted: false }), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, platform: 'darwin' }), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, hosted: false }), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, workers: 4 }), /CI_WORKER_BUDGET/u);
  }
  for (const kind of ['gates', 'shard']) {
    assert.throws(() => ciWorkerLimit(kind, hostedLinux), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, platform: 'win32' }), /CI_WORKER_BUDGET/u);
    assert.throws(() => ciWorkerLimit(kind, { ...hostedLinux, platform: 'win32', workers: 4 }), /CI_WORKER_BUDGET/u);
    assert.equal(ciWorkerLimit(kind, { ...hostedLinux, workers: 1 }), 1);
  }
});
