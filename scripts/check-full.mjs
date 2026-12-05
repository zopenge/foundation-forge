import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { createPackageManagerInvocation } from './package-manager-command.mjs';
import { verifyLocalPackages } from './package-consumer-runner.mjs';
import { createTestRunContext } from './test-run-context.mjs';
import { runScriptTestSuite } from './run-script-tests.mjs';
import { runWorkspaceCoverageBatch as runWorkspaceCoverage } from './run-workspace-coverage-batch.mjs';
import { testWorkerLimit } from './test-worker-budget.mjs';
import { openCheckCancellation } from './check-cancellation.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const scriptPath = fileURLToPath(import.meta.url);

const runPnpmScript = (name, { signal } = {}) => new Promise((resolvePromise, reject) => {
  signal?.throwIfAborted();
  const invocation = createPackageManagerInvocation('pnpm', ['run', name]);
  const child = spawn(invocation.command, invocation.args, {
    cwd: repositoryRoot, stdio: 'inherit', shell: false, windowsHide: true,
  });
  child.once('error', reject);
  child.once('close', (code) => signal?.aborted ? reject(signal.reason) : code === 0
    ? resolvePromise()
    : reject(new Error(`${name} exited with ${String(code)}`)));
});

export const runFullCheck = async ({ run = runPnpmScript, verify = verifyLocalPackages,
  createContext = createTestRunContext, scriptTests = runScriptTestSuite, coverage = runWorkspaceCoverage,
  signal, label = 'check:full', platform = process.platform, overlapConsumerStaticChecks = false,
  overlapCoverageWorkers, trailingScriptTests } = {}) => {
  const started = performance.now();
  let testRun, workspace;
  const failures = [], background = [], cancellation = new globalThis.AbortController();
  const workerLimit = testWorkerLimit();
  const lateLint = workerLimit >= 4;
  const lintWithConsumers = overlapConsumerStaticChecks && !lateLint;
  const consumerCoverageWorkers = overlapCoverageWorkers ?? (workerLimit === 8 && coverage !== false ? 6 : undefined);
  if (consumerCoverageWorkers !== undefined && (coverage === false || testWorkerLimit(consumerCoverageWorkers) + 2 > workerLimit)) {
    throw new Error('FULL_CHECK_WORKER_LIMIT');
  }
  if (trailingScriptTests && (scriptTests !== false || coverage === false)) throw new Error('FULL_CHECK_SCRIPT_PHASE');
  const overlapConsumers = consumerCoverageWorkers !== undefined;
  const waitForConsumerInstall = coverage !== false && (platform === 'win32' || overlapConsumers);
  const activeSignal = signal ? globalThis.AbortSignal.any([signal, cancellation.signal]) : cancellation.signal;
  const consumerReadiness = Promise.withResolvers();
  // 安装失败或取消也会拒绝门闩；未启用coverage时仍接收该拒绝。
  void consumerReadiness.promise.catch(() => {});
  let stopping, pipelined = false, consumerReady = false, consumerStaticChecks, scriptCompletion = Promise.resolve();
  const fail = error => {
    // 内部取消的派生拒绝已由首错记录；undefined首错也不能被默认AbortError替换。
    if (cancellation.signal.aborted && error === cancellation.signal.reason) return;
    if (!failures.includes(error)) failures.push(error);
    cancellation.abort(error);
    consumerReadiness.reject(error);
    if (!stopping) {
      try { testRun?.budget.stop(error); } catch (cleanup) { if (!failures.includes(cleanup)) failures.push(cleanup); }
      stopping = Promise.resolve().then(() => testRun?.cancel?.(error)).catch(cleanup => {
        if (!failures.includes(cleanup)) failures.push(cleanup);
      });
    }
  };
  const start = task => {
    const completion = Promise.resolve().then(task).catch(fail);
    background.push(completion);
    return completion;
  };
  const onBeforeCleanup = async (error, hasFailure = error !== undefined) => {
    // 主体首败先触发取消，避免清理门闩等到整套覆盖率自然结束。
    if (hasFailure) fail(error);
    else if (activeSignal.aborted && failures.length === 0) fail(activeSignal.reason);
    // verify在返回前等待本回调，必须先拒绝缺失ready，才能排空等待安装的coverage。
    else if (pipelined && coverage !== false && !consumerReady && failures.length === 0) fail(new Error('CONSUMER_READY_REQUIRED'));
    await Promise.allSettled(background);
    await stopping;
  };
  const timed = (name, task) => {
    const start = performance.now();
    let result;
    try { activeSignal.throwIfAborted(); result = task(); }
    catch (error) { result = Promise.reject(error); }
    return Promise.resolve(result).then(value => { activeSignal.throwIfAborted(); return value; }).finally(() => {
      process.stdout.write(`${label} ${name}: ${((performance.now() - start) / 1_000).toFixed(2)}s\n`);
    });
  };
  const runLint = () => timed('lint', () => run('lint', { signal: activeSignal }));
  const typecheckBuilt = async () => {
    await timed('typecheck:built', () => run('typecheck:built', { signal: activeSignal }));
    await timed('packages:check-cycles:built', () => run('packages:check-cycles:built', { signal: activeSignal }));
  };
  const runConsumerStaticChecks = async () => {
    if (lintWithConsumers) await runLint();
    await typecheckBuilt();
  };
  const runScripts = () => scriptTests === false ? Promise.resolve() : timed('test:scripts', () => scriptTests(testRun));
  let built = false;
  const staticChecks = [];
  const startBuiltChecks = () => {
    const scripts = pipelined ? runScripts() : Promise.resolve();
    scriptCompletion = scripts;
    if (lateLint) staticChecks.push(start(async () => { await scripts; await runLint(); }));
    if (pipelined) {
      // build之后产物只读；先避开脚本与tsc的争用，再并行静态检查和coverage。
      staticChecks.push(start(async () => { await scripts; await typecheckBuilt(); }));
      if (coverage !== false && !overlapConsumers) start(async () => {
        await scripts;
        // pnpm安装会大量写文件；避免与仍受原短时限约束的真实文件系统回归重叠。
        await consumerReadiness.promise;
        await timed('test:coverage', () => coverage({ packages: workspace.packages, context: testRun }));
      });
    }
  };
  const onBuilt = async model => {
    activeSignal.throwIfAborted();
    if (built) throw new Error('package build signaled more than once');
    built = true;
    workspace = model;
    testRun = await createContext({ packages: model.packages, signal });
    activeSignal.throwIfAborted();
    if (overlapConsumers && testRun.budget.limit !== workerLimit) throw new Error('FULL_CHECK_WORKER_LIMIT');
    pipelined = testRun.budget.limit >= 4;
    if (!pipelined || !waitForConsumerInstall) startBuiltChecks();
    return testRun;
  };
  const onConsumerReady = () => {
    activeSignal.throwIfAborted();
    if (!built || !testRun) throw new Error('CONSUMER_READY_BEFORE_BUILD');
    if (consumerReady) throw new Error('CONSUMER_READY_DUPLICATE');
    consumerReady = true;
    consumerReadiness.resolve();
    // CI 的消费者安装和工作区构建均已完成。静态检查只读产物，原生脚本测试继续等消费者和静态检查结束。
    if (overlapConsumerStaticChecks && !pipelined) consumerStaticChecks = start(runConsumerStaticChecks);
    // Windows 安装会占用本地文件系统。安装结束后才开始受短时限约束的原生脚本测试。
    if (pipelined && waitForConsumerInstall) startBuiltChecks();
    if (!overlapConsumers) return;
    // CI 共用分片等静态检查排空，避免覆盖率原生进程、编译器和消费者同时争用。
    start(async () => {
      await scriptCompletion;
      if (trailingScriptTests) await Promise.all(staticChecks);
      await timed('test:coverage', () => coverage({ packages: workspace.packages, context: testRun, workers: consumerCoverageWorkers }));
    });
  };
  try {
    if (!lateLint && !lintWithConsumers) await runLint();
    await timed('pack:check', () => verify({
      repositoryRoot,
      verificationRoot: resolve(repositoryRoot, 'tmp', 'package-verification'),
      tarballCacheRoot: resolve(repositoryRoot, 'tmp', 'check-cache', 'packs'),
      onBuilt, onConsumerReady, onBeforeCleanup, serialConsumerChecks: overlapConsumers, signal: activeSignal,
    }));
    if (!built) throw new Error('package build did not complete');
    if (pipelined && coverage !== false && !consumerReady) throw new Error('CONSUMER_READY_REQUIRED');
    if (!pipelined) {
      await (consumerStaticChecks ?? runConsumerStaticChecks());
      await runScripts();
      if (coverage !== false) await timed('test:coverage', () => coverage({ packages: workspace.packages, context: testRun }));
    }
    if (trailingScriptTests) {
      await Promise.allSettled(background);
      await timed('test:scripts', () => trailingScriptTests(testRun));
    }
  } catch (error) {
    fail(error);
  } finally {
    // 后台失败已有接收方；先等待所有已开始阶段和取消收尾，再关闭共享context。
    await onBeforeCleanup();
    try { await testRun?.finalize(); }
    catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'full check failed and context cleanup failed', { cause: failures[0] });
  signal?.throwIfAborted();
  process.stdout.write(`${label} complete: ${((performance.now() - started) / 1_000).toFixed(2)}s\n`);
};

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  let cancellation;
  try {
    if (process.argv.slice(2).some(value => value !== '--serial')) throw new Error('unsupported full check option');
    if (process.argv.includes('--serial')) process.env.FORGE_CHECK_TEST_WORKERS = '1';
    cancellation = openCheckCancellation();
    process.stdout.write(`check cancellation file: ${cancellation.path}\n`);
    testWorkerLimit(); await runFullCheck({ signal: cancellation.signal });
  }
  catch (error) { process.stderr.write(`${error?.stack ?? error}\n`); process.exitCode = 1; }
  finally { cancellation?.close(); }
}
