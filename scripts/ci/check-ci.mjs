import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { collectDistDigests, collectWorkspaceFingerprint } from '../check/check-fingerprint.mjs';
import { openCheckCancellation } from '../check/check-cancellation.mjs';
import { coverageShardDirectoryName, parseCoverageShard, persistCoverageShard, readCoverageShardArtifacts } from './ci-coverage-shards.mjs';
import { comparePreparedLinuxBuild, restorePreparedCoverageBuild, stagePreparedCoverageBuild } from './ci-coverage-build.mjs';
import { runWorkspaceCoverageBatch, mergeWorkspaceCoverage } from '../coverage/run-workspace-coverage-batch.mjs';
import { discoverPackageTestFiles } from '../coverage/run-workspace-coverage.mjs';
import { discoverWorkspacePackageModel } from '../packages/workspace-packages.mjs';
import { createTestRunContext } from '../testing/test-run-context.mjs';
import { testWorkerLimit } from '../testing/test-worker-budget.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const repoPath = file => relative(repositoryRoot, file).replaceAll('\\', '/');
const hostedActions = () => process.env.GITHUB_ACTIONS === 'true'
  && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const coverageCommands = new Set(['coverage-shard', 'merge', 'stage-build', 'restore-build', 'restore-linux-build']);
const isReleaseShardRun = () => hostedActions() && process.platform === 'linux'
  && process.env.GITHUB_WORKFLOW === 'Release' && process.env.FORGE_RELEASE_SHARDS === '2'
  && ['release', 'release-coverage'].includes(process.env.GITHUB_JOB);
const portableBuildCommands = new Set(['restore-linux-build', 'gates-from-linux', 'windows-consumer-remainder']);

export function ciWorkerLimit(kind, { workers = testWorkerLimit(), platform = process.platform, hosted = hostedActions(), release = false } = {}) {
  if (portableBuildCommands.has(kind) && (!hosted || platform !== 'win32')) throw new Error('CI_WORKER_BUDGET');
  if (workers === 4 && release && hosted && platform === 'linux' && ['coverage-shard', 'merge'].includes(kind)) return workers;
  const parallel = (workers === 2 && ['linux', 'win32'].includes(platform)) || (workers === 4 && platform === 'win32');
  if (workers === 1 || (parallel && hosted && coverageCommands.has(kind))) return workers;
  throw new Error('CI_WORKER_BUDGET');
}

export function parseCiCheckArguments(args) {
  if (args.length === 1 && args[0] === '--gates') return { kind: 'gates' };
  if (args.length !== 2) throw new Error('CI_ARGUMENT: --shard <index/count> | --merge <directory>');
  if (['--shard', '--coverage-shard'].includes(args[0])) {
    parseCoverageShard(args[1]); return { kind: args[0].slice(2), shard: args[1] };
  }
  const directoryCommands = ['--merge', '--stage-build', '--restore-build', '--restore-linux-build',
    '--gates-from-linux', '--windows-consumer-remainder'];
  if (directoryCommands.includes(args[0]) && args[1] && !args[1].startsWith('--')) {
    return { kind: args[0].slice(2), directory: args[1] };
  }
  throw new Error('CI_ARGUMENT');
}

async function binding(model, input, distDigests) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8', windowsHide: true });
  if (head.status !== 0 || !/^[a-f0-9]{40}$/u.test(head.stdout.trim())) throw new Error('CI_SOURCE_UNKNOWN');
  const commit = head.stdout.trim();
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) throw new Error('CI_SOURCE_CHANGED');
  return { commit, ...(isReleaseShardRun() ? { workflow: 'Release' } : {}), source: digest(input.files), dist: digest(distDigests ?? await collectDistDigests(model.packages)),
    node: process.version, platform: process.platform, architecture: process.arch, workers: testWorkerLimit(), repositoryRoot,
    vitest: JSON.parse(await readFile(resolve(repositoryRoot, 'node_modules/vitest/package.json'), 'utf8')).version,
    run: process.env.GITHUB_RUN_ID ?? null, attempt: process.env.GITHUB_RUN_ATTEMPT ?? null };
}

async function assertUnchanged(before) {
  const after = await collectWorkspaceFingerprint(repositoryRoot);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('CI_SOURCE_CHANGED');
}

// 仅在需要运行脚本或完整检查时加载调度模块。
const runFullCheck = async options => (await import('../check/check-full.mjs')).runFullCheck(options);

async function verifyWindowsConsumersAndTypes(signal) {
  const { verifyLocalPackages } = await import('../packages/package-consumer-runner.mjs');
  const { runPnpmScript } = await import('../check/check-full.mjs');
  signal?.throwIfAborted();
  const check = async (name, task) => {
    signal?.throwIfAborted();
    const start = performance.now();
    process.stdout.write(`CI Windows ${name} started.\n`);
    await task();
    process.stdout.write(`CI Windows ${name} passed in ${((performance.now() - start) / 1000).toFixed(2)}s.\n`);
  };
  // 两项只读同一份已比对的 dist。等待消费者清理和类型检查进程关闭后再复查产物。
  const results = await Promise.allSettled([
    check('consumers', () => verifyLocalPackages({ repositoryRoot, verificationRoot: resolve(repositoryRoot, 'tmp', 'package-verification'),
      consumerSmokePartition: 'remaining', signal })),
    check('typecheck:built', () => runPnpmScript('typecheck:built', { signal })),
  ]);
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (signal?.aborted && failures.every(error => error === signal.reason)) throw signal.reason;
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Windows consumer and type checks failed', { cause: failures[0] });
}

export async function runCiCheck(args, signal) {
  signal?.throwIfAborted();
  const command = parseCiCheckArguments(args);
  const release = isReleaseShardRun();
  const workers = ciWorkerLimit(command.kind, { release });
  const distributed = hostedActions() && process.platform === 'win32' && process.env.FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS === '1';
  if (['windows-consumer-remainder', 'gates-from-linux'].includes(command.kind) && !distributed) {
    throw new Error('CI_WINDOWS_CONSUMER_HOST_REQUIRED');
  }
  const portable = portableBuildCommands.has(command.kind);
  const requiresBuildAttempt = portable || command.kind === 'restore-build';
  const linuxBuildAttempt = requiresBuildAttempt ? process.env.FORGE_CI_LINUX_BUILD_ATTEMPT : undefined;
  if (requiresBuildAttempt && !linuxBuildAttempt) throw new Error('CI_BUILD_ATTEMPT_REQUIRED');
  const model = await discoverWorkspacePackageModel({ repositoryRoot });
  const before = await collectWorkspaceFingerprint(repositoryRoot);
  const restoreBuild = directory => restorePreparedCoverageBuild({ repositoryRoot, directory, packages: model.packages,
    attempt: process.env.GITHUB_RUN_ATTEMPT, linuxBuildAttempt, portable, bind: digests => binding(model, before, digests), signal });
  if (['stage-build', 'restore-build', 'restore-linux-build'].includes(command.kind)) {
    if (!hostedActions()) throw new Error('CI_BUILD_HOST_REQUIRED');
    const directory = resolve(repositoryRoot, command.directory), packages = model.packages;
    if (command.kind === 'stage-build') {
      await stagePreparedCoverageBuild({ repositoryRoot, directory, packages, binding: await binding(model, before), signal });
    } else {
      await restoreBuild(directory);
    }
    await assertUnchanged(before);
    signal?.throwIfAborted();
    process.stdout.write(`CI ${command.kind} completed with source and build evidence.\n`);
    return;
  }
  if (command.kind === 'gates' || command.kind === 'gates-from-linux') {
    const verify = command.kind === 'gates-from-linux' ? async options => {
      const { verifyLocalPackages } = await import('../packages/package-consumer-runner.mjs');
      return verifyLocalPackages({ ...options, prepareBuild: () => restoreBuild(resolve(repositoryRoot, command.directory)) });
    } : undefined;
    await runFullCheck({ signal, label: 'check:ci-gates', coverage: false,
      overlapConsumerStaticChecks: process.platform === 'win32' || (process.platform === 'linux' && hostedActions()),
      verify,
      ...(distributed ? { scriptTests: false, consumerSmokePartition: 'prioritized', checkTypes: false } : {}) });
    await assertUnchanged(before); signal?.throwIfAborted();
    process.stdout.write(distributed
      ? 'CI common gates complete; the Windows consumer job verifies the remaining smoke checks.\n'
      : 'CI common gates complete; coverage shards and their complete merge are still required.\n');
    return;
  }
  if (command.kind === 'windows-consumer-remainder') {
    // 对照同次运行的 Linux 构建，再实际打包和安装 Windows 作业编译的产物。
    const beforeBuild = await binding(model, before);
    await comparePreparedLinuxBuild({ repositoryRoot, directory: resolve(repositoryRoot, command.directory),
      attempt: beforeBuild.attempt, linuxBuildAttempt, binding: beforeBuild, signal });
    await verifyWindowsConsumersAndTypes(signal);
    await assertUnchanged(before);
    const afterBuild = await binding(model, before);
    if (afterBuild.dist !== beforeBuild.dist) throw new Error('CI_CONSUMER_BUILD_CHANGED');
    signal?.throwIfAborted();
    process.stdout.write('CI Windows consumer smoke checks and typecheck complete.\n');
    return;
  }
  if (command.kind === 'shard' || command.kind === 'coverage-shard') {
    const shard = parseCoverageShard(command.shard), directory = resolve(repositoryRoot, 'tmp/ci-shards');
    const windowsCoverage = distributed && command.kind === 'coverage-shard';
    const mergeWeight = process.env.FORGE_CI_WINDOWS_MERGE_WEIGHT;
    const extraWork = windowsCoverage && mergeWeight !== undefined
      ? { index: Number(process.env.FORGE_CI_WINDOWS_MERGE_INDEX), weight: Number(mergeWeight) } : undefined;
    const windowsCore = windowsCoverage && process.env.FORGE_CI_WINDOWS_CORE_COVERAGE === '1';
    try { await lstat(resolve(directory, coverageShardDirectoryName(shard.index, process.env.GITHUB_RUN_ATTEMPT ?? null))); throw new Error('CI_SHARD_OUTPUT_EXISTS'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    let partial, context;
    const coverage = async options => {
      context = options.context; partial = await runWorkspaceCoverageBatch({ ...options, shard: command.shard, extraWork, windowsCore });
    };
    if (command.kind === 'shard') await runFullCheck({ signal, label: 'check:ci-shard', coverage });
    else {
      // 构建由当前 CI 运行准备。本入口只产出分片证据。
      context = await createTestRunContext({ packages: model.packages, workers, signal });
      const failures = [];
      try {
        await coverage({ packages: model.packages, context });
      } catch (error) { failures.push(error); }
      try { await context.finalize(); } catch (error) { failures.push(error); }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'CI coverage and cleanup failed', { cause: failures[0] });
    }
    if (!partial || !context) throw new Error('CI_SHARD_INCOMPLETE');
    await assertUnchanged(before);
    const blob = await readFile(partial.blobPath), part = {
      schemaVersion: 1, kind: 'ci-coverage-shard', shard, binding: await binding(model, before),
      files: partial.result.testResults.map(value => repoPath(value.name)),
      passed: partial.result.numPassedTests, skipped: partial.result.numPendingTests,
      audit: JSON.parse(await readFile(resolve(context.root, 'summary.json'), 'utf8')),
      environmentDigest: before.environmentDigest,
    };
    signal?.throwIfAborted();
    await persistCoverageShard({ repositoryRoot, directory, blob, part });
    signal?.throwIfAborted();
    process.stdout.write(`CI coverage shard ${command.shard} completed; full evidence requires merge.\n`);
    return;
  }
  const selected = model.packages.filter(value => value.manifest.scripts?.['test:coverage']);
  const expectedFiles = (await Promise.all(selected.map(async value => (await discoverPackageTestFiles(value.packageRoot))
    .map(file => repoPath(resolve(value.packageRoot, file)))))).flat();
  const latestAttempts = process.env.FORGE_CI_EXPECTED_SHARD_ATTEMPTS;
  const hostedLinux = hostedActions() && process.platform === 'linux';
  if (latestAttempts !== undefined && (!(distributed || hostedLinux) || !/^[1-9]\d*(?:,[1-9]\d*){1,7}$/u.test(latestAttempts))) {
    throw new Error('CI_SHARD_ATTEMPT');
  }
  const expectedAttempts = release ? Array.from({ length: 2 }, () => Number(process.env.GITHUB_RUN_ATTEMPT))
    : latestAttempts?.split(',').map(Number);
  const directory = resolve(repositoryRoot, command.directory);
  const artifacts = await readCoverageShardArtifacts({ repositoryRoot, directory,
    binding: await binding(model, before), expectedFiles, expectedAttempts });
  signal?.throwIfAborted();
  const context = await createTestRunContext({ packages: model.packages, workers: 1, signal });
  const failures = [];
  try {
    const blobsDirectory = resolve(context.root, 'blobs'); await mkdir(blobsDirectory);
    for (const blob of artifacts.blobs) await writeFile(resolve(blobsDirectory, blob.name), blob.bytes, { flag: 'wx' });
    await mergeWorkspaceCoverage({ packages: selected, context, blobsDirectory, expected: artifacts.expected });
  } catch (error) { failures.push(error); }
  try { await context.finalize(); } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'CI merge and cleanup failed', { cause: failures[0] });
  await assertUnchanged(before);
  signal?.throwIfAborted();
  process.stdout.write('CI shard merge complete; all current test files and coverage verified.\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let cancellation;
  try {
    cancellation = openCheckCancellation();
    process.stdout.write(`check cancellation file: ${cancellation.path}\n`);
    await runCiCheck(process.argv.slice(2), cancellation.signal);
    cancellation.assertRunning();
  } catch (error) {
    process.stderr.write(`${error?.stack ?? error}\n`);
    if (error instanceof AggregateError) for (const cause of error.errors) process.stderr.write(`${cause?.stack ?? cause}\n`);
    process.exitCode = 1;
  } finally { cancellation?.close(); }
}
