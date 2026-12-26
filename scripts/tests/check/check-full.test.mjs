import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers';
import test from 'node:test';
import { runFullCheck } from '../../check/check-full.mjs';
import { createTestWorkerBudget } from '../../testing/test-worker-budget.mjs';

const pending = () => {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return { promise, resolve };
};
const turn = () => new Promise(accept => setImmediate(accept));

test('explicit CI gates retain all non-coverage stages and finalization for serial and wide budgets', async () => {
  for (const limit of [1, 4]) {
    const calls = [];
    const context = { budget: { limit, stop: () => calls.push('stop') }, finalize: async () => { calls.push('finalize'); } };
    await runFullCheck({ label: 'check:ci-gates', coverage: false,
      run: async name => { calls.push(name); }, createContext: async () => context,
      verify: async ({ onBuilt }) => { calls.push('pack:check'); await onBuilt({ packages: [] }); },
      scriptTests: async () => { calls.push('test:scripts'); },
    });
    assert.deepEqual([...calls].sort(), ['lint', 'pack:check', 'typecheck:built', 'packages:check-cycles:built', 'test:scripts', 'finalize'].sort());
    assert.equal(calls.at(-1), 'finalize');
  }
});

test('CI gates can delegate only the script suite and still execute every static and tarball stage', async () => {
  const calls = [];
  const context = { budget: createTestWorkerBudget({ limit: 1 }), finalize: async () => { calls.push('finalize'); } };
  await runFullCheck({ label: 'check:ci-gates', coverage: false, scriptTests: false,
    run: async name => { calls.push(name); }, createContext: async () => context,
    verify: async ({ onBuilt }) => { calls.push('pack:check'); await onBuilt({ packages: [] }); },
  });
  assert.deepEqual(calls, ['lint', 'pack:check', 'typecheck:built', 'packages:check-cycles:built', 'finalize']);
});

test('explicit Windows common gates forward their consumer partition and a full check rejects it', async () => {
  const calls = [];
  const context = { budget: createTestWorkerBudget({ limit: 1 }), finalize: async () => { calls.push('finalize'); } };
  const options = { coverage: false, scriptTests: false, consumerSmokePartition: 'prioritized',
    run: async name => { calls.push(name); }, createContext: async () => context,
    verify: async ({ onBuilt, consumerSmokePartition }) => {
      assert.equal(consumerSmokePartition, 'prioritized');
      calls.push('pack:check');
      await onBuilt({ packages: [] });
    },
  };
  await runFullCheck(options);
  assert.deepEqual(calls, ['lint', 'pack:check', 'typecheck:built', 'packages:check-cycles:built', 'finalize']);
  await assert.rejects(runFullCheck({ ...options, coverage: async () => {} }), /FULL_CHECK_CONSUMER_PARTITION/u);
  calls.length = 0;
  await runFullCheck({ ...options, checkTypes: false });
  assert.deepEqual(calls, ['lint', 'pack:check', 'packages:check-cycles:built', 'finalize']);
  await assert.rejects(runFullCheck({ ...options, consumerSmokePartition: undefined, checkTypes: false }), /FULL_CHECK_TYPECHECK_REQUIRED/u);
  calls.length = 0;
  await runFullCheck({ ...options, checkTypes: false, checkLint: false, overlapConsumerStaticChecks: true });
  assert.deepEqual(calls, ['pack:check', 'packages:check-cycles:built', 'finalize']);
  await assert.rejects(runFullCheck({ ...options, consumerSmokePartition: undefined, checkLint: false }), /FULL_CHECK_LINT_REQUIRED/u);
  await assert.rejects(runFullCheck({ ...options, coverage: async () => {}, checkLint: false }), /FULL_CHECK_CONSUMER_PARTITION/u);
});

test('CI gates start lint and type checks only after consumer installation and drain before scripts', async () => {
  const calls = [], consumer = pending(), typecheck = pending();
  const context = { budget: createTestWorkerBudget({ limit: 1 }), finalize: async () => { calls.push('finalize'); } };
  const work = runFullCheck({ coverage: false, overlapConsumerStaticChecks: true, createContext: async () => context,
    run: async name => { calls.push(name); if (name === 'typecheck:built') await typecheck.promise; },
    verify: async ({ onBuilt, onConsumerReady, onBeforeCleanup }) => {
      await onBuilt({ packages: [] });
      calls.push('consumer install finished');
      await onConsumerReady();
      await consumer.promise;
      calls.push('consumers finished');
      await onBeforeCleanup();
    },
    scriptTests: async () => { calls.push('test:scripts'); },
  });
  try {
    await turn();
    assert.deepEqual(calls, ['consumer install finished', 'lint', 'typecheck:built']);
    consumer.resolve();
    await turn();
    assert.equal(calls.at(-1), 'consumers finished');
    typecheck.resolve();
    await work;
    assert.deepEqual(calls, ['consumer install finished', 'lint', 'typecheck:built', 'consumers finished',
      'packages:check-cycles:built', 'test:scripts', 'finalize']);
  } finally {
    consumer.resolve();
    typecheck.resolve();
    await work;
  }
});

test('overlapped static check failures drain consumers and keep the original error', async t => {
  const stages = ['lint', 'typecheck:built'];
  for (const failedStage of stages) await t.test(failedStage, async () => {
    const failure = new Error(`${failedStage} failed`), consumer = pending(), cancelled = pending(), calls = [];
    const context = { budget: createTestWorkerBudget({ limit: 1 }),
      cancel: async reason => { assert.equal(reason, failure); cancelled.resolve(); },
      finalize: async () => { calls.push('finalize'); },
    };
    const work = runFullCheck({ coverage: false, overlapConsumerStaticChecks: true, createContext: async () => context,
      run: async name => { calls.push(name); if (name === failedStage) throw failure; },
      verify: async ({ onBuilt, onConsumerReady, onBeforeCleanup }) => {
        await onBuilt({ packages: [] });
        onConsumerReady();
        await consumer.promise;
        calls.push('consumers finished');
        await onBeforeCleanup();
      },
      scriptTests: async () => { calls.push('test:scripts'); },
    });
    const rejected = assert.rejects(work, error => error === failure);
    const expected = stages.slice(0, stages.indexOf(failedStage) + 1);
    try {
      await cancelled.promise;
      assert.deepEqual(calls, expected);
    } finally {
      consumer.resolve();
      await rejected;
    }
    assert.deepEqual(calls, [...expected, 'consumers finished', 'finalize']);
  });
});

test('Windows pipelined coverage waits for the clean consumer install before starting script tests', async () => {
  const calls = [], started = pending();
  const context = { budget: createTestWorkerBudget({ limit: 4 }), finalize: async () => {} };
  await runFullCheck({ platform: 'win32', run: async () => {}, createContext: async () => context,
    verify: async ({ onBuilt, onConsumerReady, onBeforeCleanup }) => {
      await onBuilt({ packages: [] });
      await turn();
      assert.deepEqual(calls, []);
      calls.push('installed');
      onConsumerReady();
      await started.promise;
      await onBeforeCleanup();
    },
    scriptTests: async () => { calls.push('scripts'); started.resolve(); },
    coverage: async () => { calls.push('coverage'); },
  });
  assert.deepEqual(calls, ['installed', 'scripts', 'coverage']);
});

test('full heavy stages wait for lint, packing and consumers before types, scripts and coverage', async () => {
  const phases = ['lint', 'build', 'packing', 'consumers', 'typecheck:built', 'packages:check-cycles:built', 'test:scripts', 'test:coverage'];
  const gates = Object.fromEntries(phases.map(name => [name, pending()])), calls = [];
  let created = 0, finalized = 0, consumerContext;
  const context = { budget: createTestWorkerBudget({ limit: 2 }), finalize: async () => {
    finalized++; assert.equal(context.budget.summary().activeWorkers, 0);
  } };
  const phase = async name => { calls.push(name); await gates[name].promise; };
  const work = runFullCheck({ run: phase,
    createContext: async () => { created++; return context; },
    verify: async ({ onBuilt }) => {
      calls.push('pack:check'); await gates.build.promise;
      consumerContext = await onBuilt({ packages: [] });
      await gates.packing.promise; calls.push('consumers');
      await Promise.all([1, 2].map(index => context.budget.run({ name: `consumer-${index}`, workers: 1 }, () => gates.consumers.promise)));
    },
    scriptTests: value => { assert.equal(value, consumerContext); return value.budget.run({ name: 'scripts', workers: 2 }, () => phase('test:scripts')); },
    coverage: ({ context: value }) => { assert.equal(value, consumerContext); return value.budget.run({ name: 'coverage', workers: 2 }, () => phase('test:coverage')); },
  });
  try {
    assert.deepEqual(calls, ['lint']);
    gates.lint.resolve(); await turn(); assert.deepEqual(calls, ['lint', 'pack:check']); assert.equal(created, 0);
    gates.build.resolve(); await turn(); assert.equal(created, 1); assert.deepEqual(calls, ['lint', 'pack:check']);
    gates.packing.resolve(); await turn(); assert.deepEqual(calls, ['lint', 'pack:check', 'consumers']);
    assert.equal(context.budget.summary().activeWorkers, 2);
    gates.consumers.resolve(); await turn(); assert.equal(calls.at(-1), 'typecheck:built');
    assert.equal(context.budget.summary().activeWorkers, 0);
    for (const [name, next] of [['typecheck:built', 'packages:check-cycles:built'], ['packages:check-cycles:built', 'test:scripts'], ['test:scripts', 'test:coverage']]) {
      gates[name].resolve(); await turn(); assert.equal(calls.at(-1), next);
    }
    gates['test:coverage'].resolve(); await work;
    assert.equal(created, 1); assert.equal(finalized, 1); assert.equal(context.budget.summary().peakWorkers, 2);
  } finally { for (const gate of Object.values(gates)) gate.resolve(); await Promise.allSettled([work]); }
});

test('full stage failures stop later stages and finalize the created context once', async t => {
  const order = ['lint', 'pack:check', 'consumers', 'typecheck:built', 'packages:check-cycles:built', 'test:scripts', 'test:coverage'];
  for (const failed of order) await t.test(failed, async () => {
    const calls = [], failure = new Error(`failed ${failed}`); let finalized = 0, stopped;
    const context = { budget: { stop: error => { stopped = error; } }, finalize: async () => { finalized++; } };
    const phase = async name => { calls.push(name); if (name === failed) throw failure; };
    await assert.rejects(runFullCheck({ run: phase, createContext: async () => context,
      verify: async ({ onBuilt }) => { await phase('pack:check'); await onBuilt({ packages: [] }); await phase('consumers'); },
      scriptTests: () => phase('test:scripts'), coverage: () => phase('test:coverage'),
    }), error => error === failure);
    assert.deepEqual(calls, order.slice(0, order.indexOf(failed) + 1));
    assert.equal(finalized, order.indexOf(failed) > 1 ? 1 : 0);
    if (finalized) assert.equal(stopped, failure);
  });
});

test('full check waits for failed consumer siblings to drain before finalizing', async () => {
  const finish = pending(), failure = new Error('consumer failed'), calls = [];
  let siblingClosed = false, finalized = false;
  const context = { budget: createTestWorkerBudget({ limit: 2 }), finalize: async () => {
    finalized = true; assert.equal(siblingClosed, true); assert.equal(context.budget.summary().activeWorkers, 0);
  } };
  const work = runFullCheck({ run: async name => { calls.push(name); }, createContext: async () => context,
    verify: async ({ onBuilt }) => {
      await onBuilt({ packages: [] });
      await Promise.allSettled([
        context.budget.run({ name: 'failed import', workers: 1 }, async () => { await Promise.resolve(); throw failure; }),
        context.budget.run({ name: 'smoke sibling', workers: 1 }, async () => { await finish.promise; siblingClosed = true; }),
      ]);
      throw failure;
    }, scriptTests: async () => { calls.push('scripts'); }, coverage: async () => { calls.push('coverage'); },
  });
  const rejected = assert.rejects(work, error => error === failure);
  try { await turn(); assert.equal(finalized, false); assert.deepEqual(calls, ['lint']); }
  finally { finish.resolve(); await rejected; }
  assert.equal(finalized, true); assert.deepEqual(calls, ['lint']);
});

test('full check preserves its primary failure if the final context audit also fails', async () => {
  const primary = new Error('typecheck failed'), audit = new Error('audit failed'); let finalized = 0;
  await assert.rejects(runFullCheck({ run: async name => { if (name === 'typecheck:built') throw primary; },
    createContext: async () => ({ budget: { stop() {} }, finalize: async () => { finalized++; throw audit; } }),
    verify: async ({ onBuilt }) => { await onBuilt({ packages: [] }); }, scriptTests: async () => {}, coverage: async () => {},
  }), error => error instanceof AggregateError && error.errors.includes(primary) && error.errors.includes(audit));
  assert.equal(finalized, 1);
});
