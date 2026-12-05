import assert from 'node:assert/strict';
import test from 'node:test';

test('CI entry explicitly distinguishes partial shards from report merging', async () => {
  const { parseCiCheckArguments } = await import('../check-ci.mjs');
  assert.deepEqual(parseCiCheckArguments(['--shard', '1/2']), { kind: 'shard', shard: '1/2' });
  assert.deepEqual(parseCiCheckArguments(['--merge', 'tmp/ci-shards']), { kind: 'merge', directory: 'tmp/ci-shards' });
  assert.deepEqual(parseCiCheckArguments(['--stage-build', 'tmp/ci-build']), { kind: 'stage-build', directory: 'tmp/ci-build' });
  assert.deepEqual(parseCiCheckArguments(['--restore-build', 'tmp/ci-build']), { kind: 'restore-build', directory: 'tmp/ci-build' });
  for (const args of [[], ['--full'], ['--shard'], ['--shard', '0/2'], ['--merge'],
    ['--merge', '--shard'], ['--shard', '1/2', '--full']]) assert.throws(() => parseCiCheckArguments(args), /CI_/u);
});

test('CI can run common gates once and explicitly partial coverage on independent workers', async () => {
  const { parseCiCheckArguments } = await import('../check-ci.mjs');
  assert.deepEqual(parseCiCheckArguments(['--gates']), { kind: 'gates' });
  assert.deepEqual(parseCiCheckArguments(['--coverage-shard', '3/8']), { kind: 'coverage-shard', shard: '3/8' });
  for (const args of [['--gates', 'extra'], ['--coverage-shard'], ['--coverage-shard', '9/8']])
    assert.throws(() => parseCiCheckArguments(args), /CI_/u);
});

test('hosted Linux can run complete coverage in four audited slots', async () => {
  const { ciWorkerLimit, parseCiCheckArguments } = await import('../check-ci.mjs');
  assert.deepEqual(parseCiCheckArguments(['--coverage']), { kind: 'coverage' });
  assert.throws(() => parseCiCheckArguments(['--coverage', '1/2']), /CI_ARGUMENT/u);
  const hostedLinux = { hosted: true, platform: 'linux', workers: 4 };
  assert.equal(ciWorkerLimit('coverage', hostedLinux), 4);
  assert.equal(ciWorkerLimit('coverage', { ...hostedLinux, workers: 2 }), 2);
  assert.throws(() => ciWorkerLimit('coverage', { ...hostedLinux, hosted: false }), /CI_WORKER_BUDGET/u);
  assert.throws(() => ciWorkerLimit('coverage', { ...hostedLinux, platform: 'win32' }), /CI_WORKER_BUDGET/u);
});

test('only hosted Windows may reserve four slots for a shared gate and coverage shard', async () => {
  const { ciWorkerLimit, parseCiCheckArguments } = await import('../check-ci.mjs');
  assert.deepEqual(parseCiCheckArguments(['--coverage-shard-with-gates', '4/4']), { kind: 'coverage-shard-with-gates', shard: '4/4' });
  const hosted = { hosted: true, platform: 'win32', workers: 4 };
  assert.equal(ciWorkerLimit('coverage-shard-with-gates', hosted), 4);
  for (const options of [{ hosted: false }, { platform: 'linux' }, { workers: 2 }, { workers: 1 }]) {
    assert.throws(() => ciWorkerLimit('coverage-shard-with-gates', { ...hosted, ...options }), /CI_WORKER_BUDGET/u);
  }
});

test('the two-worker budget belongs only to hosted coverage and its build evidence', async () => {
  const { ciWorkerLimit } = await import('../check-ci.mjs');
  const hostedLinux = { hosted: true, platform: 'linux', workers: 2 };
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
