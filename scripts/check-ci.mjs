import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDistDigests, collectWorkspaceFingerprint } from './check-fingerprint.mjs';
import { runFullCheck } from './check-full.mjs';
import { openCheckCancellation } from './check-cancellation.mjs';
import { assertCoverageBinding, assertCoverageShardAudit, coverageShardDirectoryName, parseCoverageShard,
  persistCoverageShard, readCoverageShardArtifacts } from './ci-coverage-shards.mjs';
import { restorePreparedCoverageBuild, stagePreparedCoverageBuild } from './ci-coverage-build.mjs';
import { discoverScriptTestFiles, runScriptTestSuite, selectCiScriptShard } from './run-script-tests.mjs';
import { runWorkspaceCoverageBatch, mergeWorkspaceCoverage } from './run-workspace-coverage-batch.mjs';
import { discoverPackageTestFiles } from './run-workspace-coverage.mjs';
import { discoverWorkspacePackageModel } from './workspace-packages.mjs';
import { createTestRunContext } from './test-run-context.mjs';
import { testWorkerLimit } from './test-worker-budget.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const repoPath = file => relative(repositoryRoot, file).replaceAll('\\', '/');
const hostedActions = () => process.env.GITHUB_ACTIONS === 'true'
  && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const coverageCommands = new Set(['coverage-shard', 'merge', 'stage-build', 'restore-build']);

export function ciWorkerLimit(kind, { workers = testWorkerLimit(), platform = process.platform, hosted = hostedActions() } = {}) {
  if (kind === 'coverage' && (workers === 2 || workers === 4) && platform === 'linux' && hosted) return workers;
  if (kind === 'coverage-shard-with-gates') {
    if (workers === 4 && platform === 'win32' && hosted) return workers;
    throw new Error('CI_WORKER_BUDGET');
  }
  const parallel = (workers === 2 && ['linux', 'win32'].includes(platform)) || (workers === 4 && platform === 'win32');
  if (workers === 1 || (parallel && hosted && coverageCommands.has(kind))) return workers;
  throw new Error('CI_WORKER_BUDGET');
}

export function parseCiCheckArguments(args) {
  if (args.length === 1 && args[0] === '--gates') return { kind: 'gates' };
  if (args.length === 1 && args[0] === '--coverage') return { kind: 'coverage' };
  if (args.length !== 2) throw new Error('CI_ARGUMENT: --coverage | --shard <index/count> | --merge <directory>');
  if (['--shard', '--coverage-shard', '--coverage-shard-with-gates'].includes(args[0])) {
    parseCoverageShard(args[1]); return { kind: args[0].slice(2), shard: args[1] };
  }
  if (['--merge', '--stage-build', '--restore-build'].includes(args[0]) && args[1] && !args[1].startsWith('--')) {
    return { kind: args[0].slice(2), directory: args[1] };
  }
  throw new Error('CI_ARGUMENT');
}

async function binding(model, input, distDigests) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8', windowsHide: true });
  if (head.status !== 0 || !/^[a-f0-9]{40}$/u.test(head.stdout.trim())) throw new Error('CI_SOURCE_UNKNOWN');
  const commit = head.stdout.trim();
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) throw new Error('CI_SOURCE_CHANGED');
  return { commit, source: digest(input.files), dist: digest(distDigests ?? await collectDistDigests(model.packages)),
    node: process.version, platform: process.platform, architecture: process.arch, workers: testWorkerLimit(), repositoryRoot,
    vitest: JSON.parse(await readFile(resolve(repositoryRoot, 'node_modules/vitest/package.json'), 'utf8')).version,
    run: process.env.GITHUB_RUN_ID ?? null, attempt: process.env.GITHUB_RUN_ATTEMPT ?? null };
}

async function assertUnchanged(before) {
  const after = await collectWorkspaceFingerprint(repositoryRoot);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('CI_SOURCE_CHANGED');
}

async function withCoverageContext({ packages, workers, signal }, run) {
  const context = await createTestRunContext({ packages, workers, signal });
  const failures = [];
  try { await run(context); } catch (error) { failures.push(error); }
  try { await context.finalize(); } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'CI coverage and cleanup failed', { cause: failures[0] });
  return context;
}

export async function runCiCheck(args, signal) {
  signal?.throwIfAborted();
  const command = parseCiCheckArguments(args);
  const workers = ciWorkerLimit(command.kind);
  const model = await discoverWorkspacePackageModel({ repositoryRoot });
  const before = await collectWorkspaceFingerprint(repositoryRoot);
  const distributed = hostedActions() && process.platform === 'win32' && process.env.FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS === '1';
  if (command.kind === 'stage-build' || command.kind === 'restore-build') {
    if (!hostedActions()) throw new Error('CI_BUILD_HOST_REQUIRED');
    const directory = resolve(repositoryRoot, command.directory), packages = model.packages;
    if (command.kind === 'stage-build') {
      await stagePreparedCoverageBuild({ repositoryRoot, directory, packages, binding: await binding(model, before), signal });
    } else {
      await restorePreparedCoverageBuild({ repositoryRoot, directory, packages, attempt: process.env.GITHUB_RUN_ATTEMPT,
        bind: digests => binding(model, before, digests), signal });
    }
    await assertUnchanged(before);
    signal?.throwIfAborted();
    process.stdout.write(`CI ${command.kind} completed with source and build evidence.\n`);
    return;
  }
  if (command.kind === 'gates') {
    await runFullCheck({ signal, label: 'check:ci-gates', coverage: false, overlapConsumerStaticChecks: process.platform === 'win32',
      ...(distributed ? { scriptTests: false } : {}) });
    await assertUnchanged(before); signal?.throwIfAborted();
    process.stdout.write('CI common gates complete; coverage shards and their complete merge are still required.\n');
    return;
  }
  if (command.kind === 'coverage') {
    const prepared = await binding(model, before);
    const context = await withCoverageContext({ packages: model.packages, workers, signal }, async context => {
      await runWorkspaceCoverageBatch({ packages: model.packages, context, prioritizeLongFiles: true });
    });
    await assertUnchanged(before);
    assertCoverageBinding(await binding(model, before), prepared);
    assertCoverageShardAudit(JSON.parse(await readFile(resolve(context.root, 'summary.json'), 'utf8')), workers);
    signal?.throwIfAborted();
    process.stdout.write('CI complete coverage verified every current test file and audited worker closure.\n');
    return;
  }
  const shardWithGates = command.kind === 'coverage-shard-with-gates';
  if (command.kind === 'shard' || command.kind === 'coverage-shard' || shardWithGates) {
    const shard = parseCoverageShard(command.shard), directory = resolve(repositoryRoot, 'tmp/ci-shards');
    const gatesIndex = process.env.FORGE_CI_WINDOWS_GATES_INDEX;
    if ((distributed && gatesIndex === String(shard.index)) !== shardWithGates) throw new Error('CI_WINDOWS_GATES_SHARD');
    try { await lstat(resolve(directory, coverageShardDirectoryName(shard.index, process.env.GITHUB_RUN_ATTEMPT ?? null))); throw new Error('CI_SHARD_OUTPUT_EXISTS'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    let partial, context, scriptFiles;
    const coverage = async options => {
      context = options.context;
      partial = await runWorkspaceCoverageBatch({ ...options, shard: command.shard,
        concurrentShard: distributed && gatesIndex !== undefined ? Number(gatesIndex) : undefined });
    };
    const runShardScripts = async context => {
      signal?.throwIfAborted();
      const files = await selectCiScriptShard(shard);
      await runScriptTestSuite(context, { files, serial: true });
      scriptFiles = files.map(repoPath);
    };
    if (command.kind === 'shard') await runFullCheck({ signal, label: 'check:ci-shard', coverage });
    else if (shardWithGates) await runFullCheck({ signal, label: 'check:ci-windows-gates-shard', coverage,
      scriptTests: false, overlapCoverageWorkers: 2, trailingScriptTests: runShardScripts });
    else {
      // 构建由当前 CI 运行准备。本入口只产出分片证据。
      await withCoverageContext({ packages: model.packages, workers, signal }, async context => {
        await coverage({ packages: model.packages, context });
        if (distributed) await runShardScripts(context);
      });
    }
    if (!partial || !context) throw new Error('CI_SHARD_INCOMPLETE');
    await assertUnchanged(before);
    const blob = await readFile(partial.blobPath), part = {
      schemaVersion: 1, kind: 'ci-coverage-shard', shard, binding: await binding(model, before),
      files: partial.result.testResults.map(value => repoPath(value.name)),
      ...(scriptFiles ? { scriptFiles } : {}),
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
  const expectedScripts = distributed ? (await discoverScriptTestFiles()).map(repoPath) : undefined;
  const latestAttempts = process.env.FORGE_CI_EXPECTED_SHARD_ATTEMPTS;
  if (latestAttempts !== undefined && (!distributed || !/^[1-9]\d*(?:,[1-9]\d*){1,7}$/u.test(latestAttempts))) {
    throw new Error('CI_SHARD_ATTEMPT');
  }
  const expectedAttempts = latestAttempts?.split(',').map(Number);
  const directory = resolve(repositoryRoot, command.directory);
  const artifacts = await readCoverageShardArtifacts({ repositoryRoot, directory,
    binding: await binding(model, before), expectedFiles, expectedScripts, expectedAttempts });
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
  } catch (error) { process.stderr.write(`${error?.stack ?? error}\n`); process.exitCode = 1; }
  finally { cancellation?.close(); }
}
