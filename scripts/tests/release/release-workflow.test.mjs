import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parse } from 'yaml';

import { discoverWorkspacePackageModel } from '../../packages/workspace-packages.mjs';
import { ensureTestTemporaryDirectory } from '../../shared/test-temporary-directory.mjs';

const releaseWorkflowUrl = new URL('../../../.github/workflows/release.yml', import.meta.url);
const ciWorkflowUrl = new URL('../../../.github/workflows/ci.yml', import.meta.url);
const agentsUrl = new URL('../../../AGENTS.md', import.meta.url);
const packageJsonUrl = new URL('../../../package.json', import.meta.url);
const publishIfNeededUrl = new URL('../../release/publish-if-needed.mjs', import.meta.url);
const releaseRunbookUrl = new URL('../../../docs/maintenance/releases.md', import.meta.url);
const windowsPnpmInstallerUrl = new URL('../../ci/setup-windows-ci-pnpm.mjs', import.meta.url);
const dataDrivenScriptUrls = [
  new URL('../../packages/package-consumer-runner.mjs', import.meta.url),
  new URL('../../release/publish-if-needed.mjs', import.meta.url),
  new URL('../../release/report-first-publish.mjs', import.meta.url),
  new URL('../../packages/verify-packages.mjs', import.meta.url),
  new URL('../../release/verify-prerelease-versions.mjs', import.meta.url),
  new URL('../../packages/workspace-packages.mjs', import.meta.url),
];

async function readWorkflow(url) {
  return parse(await readFile(url, 'utf8'));
}

function startWorkflowProbe(args, options) {
  const result = Promise.withResolvers();
  let outcome;
  const child = execFile(process.execPath, args, { ...options, windowsHide: true }, (error, stdout) => {
    outcome = { error, stdout };
  });
  child.once('close', () => {
    if (!outcome) { result.reject(new Error('CI_PROBE_RESULT_MISSING')); return; }
    if (outcome.error) result.reject(outcome.error); else result.resolve({ stdout: outcome.stdout });
  });
  return { child, completion: result.promise };
}

test('a cancelled CI budget probe waits for its actual child close before rejecting', async t => {
  const controller = new globalThis.AbortController();
  const { child, completion } = startWorkflowProbe(['-e', 'setInterval(()=>{},1000)'], {
    signal: globalThis.AbortSignal.any([t.signal, controller.signal]),
  });
  let closed = false;
  const closure = new Promise(accept => child.once('close', () => { closed = true; accept(); }));
  child.once('spawn', () => { controller.abort(); });
  const observed = completion.then(() => undefined, error => error);
  try {
    assert.equal((await observed)?.code, 'ABORT_ERR');
    assert.equal(closed, true);
  } finally { controller.abort(); await closure; await observed; }
});

test('CI worker selections reach the real repository budget and keep common gates serial', async t => {
  const workflow = await readWorkflow(ciWorkflowUrl);
  for (const [job, expected] of [['build-linux', 2],
    ['verify', 2], ['verify-windows', 4], ['verify-gates', 1], ['verify-windows-consumers', 1], ['verify-windows-types', 1],
    ['verify-windows-lint', 1], ['verify-linux-scripts', 1], ['verify-windows-scripts', 1]]) {
    const selected = { ...workflow.jobs[job].env };
    // 在独立子进程中清除外层测试的预算注入，重现 Actions 根命令的实际环境。
    const { completion } = startWorkflowProbe(['--input-type=module', '-e', `
      import {setImmediate} from 'node:timers/promises';
      import {createTestWorkerBudget} from ${JSON.stringify(new URL('../../testing/test-worker-budget.mjs', import.meta.url).href)};
      const budget=createTestWorkerBudget(), gate=Promise.withResolvers(); let running=0, peak=0;
      const tasks=[0,1,2,3].map(index=>budget.run({name:String(index),workers:1},async()=>{
        running++;peak=Math.max(peak,running);await gate.promise;running--;
      }));
      await setImmediate(); const observed=peak; gate.resolve(); await Promise.all(tasks);
      console.log(JSON.stringify({limit:budget.limit,peak:observed,active:budget.summary().activeWorkers}));
    `], { signal: t.signal, windowsHide: true, env: { ...process.env,
      VITEST_MAX_WORKERS: undefined, FORGE_CHECK_TEST_WORKERS: undefined, ...selected } });
    assert.deepEqual(JSON.parse((await completion).stdout), { limit: expected, peak: expected, active: 0 }, job);
  }
});

test('Release reserves four slots through the real budget and drains every reservation', async t => {
  const workflow = await readWorkflow(releaseWorkflowUrl);
  const { completion } = startWorkflowProbe(['--input-type=module', '-e', `
    import {setImmediate} from 'node:timers/promises';
    import {createTestWorkerBudget} from ${JSON.stringify(new URL('../../testing/test-worker-budget.mjs', import.meta.url).href)};
    const budget=createTestWorkerBudget(), gate=Promise.withResolvers(); let running=0, peak=0;
    const tasks=Array.from({length:5},(_,index)=>budget.run({name:String(index),workers:1},async()=>{
      running++;peak=Math.max(peak,running);await gate.promise;running--;
    }));
    await setImmediate(); const observed=peak; gate.resolve(); await Promise.all(tasks);
    console.log(JSON.stringify({limit:budget.limit,peak:observed,...budget.summary()}));
  `], { signal: t.signal, env: { ...process.env, VITEST_MAX_WORKERS: undefined,
    FORGE_CHECK_TEST_WORKERS: undefined, ...workflow.env, ...workflow.jobs.release.env } });
  assert.deepEqual(JSON.parse((await completion).stdout), {
    limit: 4, peak: 4, activeWorkers: 0, peakWorkers: 4, started: 5, finished: 5, failed: false,
  });
});

function releaseSteps(workflow) {
  return workflow.jobs.release.steps;
}

test('uses a repository-scoped release App token for every Changesets write', async () => {
  const [workflow, source] = await Promise.all([
    readWorkflow(releaseWorkflowUrl),
    readFile(releaseWorkflowUrl, 'utf8'),
  ]);
  const steps = releaseSteps(workflow);
  const checkoutStep = steps.find((step) => step.uses === 'actions/checkout@v6');
  const preflight = steps.find((step) => step.id === 'validate-release-app');
  const tokenStep = steps.find((step) => step.uses === 'actions/create-github-app-token@v3');
  const changesetsStep = steps.find((step) => step.uses === 'changesets/action@v2');

  assert.ok(tokenStep, 'release workflow must create an installation token');
  assert.equal(tokenStep.id, 'release-app-token');
  assert.equal(tokenStep.if, "github.event_name == 'push'");
  assert.deepEqual(tokenStep.with, {
    'client-id': '${{ vars.RELEASE_APP_CLIENT_ID }}',
    'private-key': '${{ secrets.RELEASE_APP_PRIVATE_KEY }}',
    repositories: '${{ github.event.repository.name }}',
    'permission-contents': 'write',
    'permission-pull-requests': 'write',
  });
  assert.equal(changesetsStep.if, tokenStep.if);
  assert.equal(changesetsStep.with['github-token'], '${{ steps.release-app-token.outputs.token }}');
  assert.equal(changesetsStep.with['push-with-git-cli'], undefined);
  assert.equal(checkoutStep.with.token, undefined);
  assert.ok(steps.indexOf(preflight) < steps.indexOf(tokenStep));
  assert.ok(steps.indexOf(tokenStep) < steps.indexOf(changesetsStep));
  assert.notEqual(changesetsStep.with['github-token'], '${{ secrets.GITHUB_TOKEN }}');
  assert.doesNotMatch(source, /secrets\.GITHUB_TOKEN/u);
});

test('fails closed when release App configuration is absent', async () => {
  const workflow = await readWorkflow(releaseWorkflowUrl);
  const steps = releaseSteps(workflow);
  const preflight = steps.find((step) => step.id === 'validate-release-app');
  const tokenStep = steps.find((step) => step.id === 'release-app-token');

  assert.ok(preflight, 'release workflow must validate App configuration');
  assert.equal(preflight.if, "github.event_name == 'push'");
  assert.equal(preflight.if, tokenStep.if);
  assert.deepEqual(preflight.env, {
    RELEASE_APP_CLIENT_ID: '${{ vars.RELEASE_APP_CLIENT_ID }}',
    RELEASE_APP_PRIVATE_KEY: '${{ secrets.RELEASE_APP_PRIVATE_KEY }}',
  });
  assert.match(preflight.run, /RELEASE_APP_CLIENT_ID/u);
  assert.match(preflight.run, /RELEASE_APP_PRIVATE_KEY/u);
  assert.match(preflight.run, /exit 1/u);
  assert.doesNotMatch(preflight.run, /continue-on-error|GITHUB_TOKEN/u);
});

test('allows CI only through an explicit manual dispatch', async () => {
  const workflow = await readWorkflow(ciWorkflowUrl);

  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  const benchmarkInput = workflow.on.workflow_dispatch?.inputs?.['linux-scan-benchmark'];
  assert.equal(benchmarkInput?.type, 'boolean');
  assert.equal(benchmarkInput.default, false);
  assert.equal(workflow.jobs['linux-scan-benchmark'].if, 'inputs.linux-scan-benchmark');
});

test('every CI producer and merger uses one exact Node patch instead of a floating cache match', async () => {
  const workflow = await readWorkflow(ciWorkflowUrl);
  const version = workflow.env?.FORGE_CI_NODE_VERSION;
  assert.match(version ?? '', /^24\.\d+\.\d+$/u);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'complete') continue;
    const setup = job.steps.filter(step => step.uses === 'actions/setup-node@v6');
    assert.equal(setup.length, 1, name);
    const env = { ...workflow.env, ...job.env, ...setup[0].env };
    const request = String(setup[0].with['node-version']).replace(/\$\{\{\s*env\.([\w_]+)\s*\}\}/gu,
      (_, key) => String(env[key] ?? ''));
    assert.match(request, /^24\.\d+\.\d+$/u, name);
    assert.equal(request, version, name);
  }
});

test('Windows CI installs the pinned pnpm directly before restoring the existing dependency cache', async () => {
  const workflow = await readWorkflow(ciWorkflowUrl);
  const setup = './.github/actions/setup-windows-ci-pnpm';
  for (const name of ['verify-windows', 'verify-windows-consumers', 'verify-windows-types', 'verify-windows-lint',
    'verify-windows-scripts', 'verify-gates']) {
    const { steps } = workflow.jobs[name];
    const pnpm = steps.find(step => step.uses === setup);
    assert.ok(pnpm, name);
    assert.ok(steps.indexOf(pnpm) < steps.findIndex(step => step.uses === 'actions/setup-node@v6'), name);
    assert.equal(steps.find(step => step.uses === 'actions/setup-node@v6').with.cache, 'pnpm');
    if (name !== 'verify-gates') assert.equal(steps.some(step => step.uses === 'pnpm/action-setup@v6'), false);
    else {
      assert.equal(pnpm.if, "matrix.os == 'windows-2025'");
      assert.equal(steps.find(step => step.uses === 'pnpm/action-setup@v6').if, "matrix.os != 'windows-2025'");
    }
  }
  const action = await readWorkflow(new URL('../../../.github/actions/setup-windows-ci-pnpm/action.yml', import.meta.url));
  assert.equal(action.runs.using, 'composite');
  assert.deepEqual(action.runs.steps, [{ shell: 'cmd', run: 'node scripts/ci/setup-windows-ci-pnpm.mjs' }]);
  assert.doesNotMatch(await readFile(windowsPnpmInstallerUrl, 'utf8'), /npm install|npm config set|--global|NODE_AUTH_TOKEN/u);
  assert.equal(action.inputs, undefined);
  assert.equal(action.outputs, undefined);
  assert.equal(workflow.jobs.merge, undefined);
});

async function windowsPnpmFixture(t) {
  const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const base = await ensureTestTemporaryDirectory(repositoryRoot, resolve(repositoryRoot, 'tmp/tests'));
  const root = await mkdtemp(join(base, 'pnpm-ci-'));
  const owned = await lstat(root);
  t.after(async () => {
    const current = await lstat(root);
    assert.ok(!current.isSymbolicLink() && current.dev === owned.dev && current.ino === owned.ino);
    await rm(root, { recursive: true, force: true });
  });
  const env = {
    RUNNER_TEMP: join(root, 'runner temp'),
    GITHUB_PATH: join(root, 'github-path'),
    GITHUB_ENV: join(root, 'github-env'),
  };
  const version = '10.2.3';
  const tarball = 'https://registry.npmjs.org/pnpm/-/pnpm-10.2.3.tgz';
  await mkdir(env.RUNNER_TEMP);
  await writeFile(env.GITHUB_PATH, 'existing-path\n');
  await writeFile(env.GITHUB_ENV, 'existing=value\n');
  const outputs = () => Promise.all([env.GITHUB_PATH, env.GITHUB_ENV].map(file => readFile(file, 'utf8')));
  return { root, env, version, tarball, outputs };
}

async function makePnpmArchive(root, cliSource) {
  const bin = join(root, 'package', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'pnpm.cjs'), cliSource);
  const archive = join(root, 'fixture.tgz');
  execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-czf', archive, '-C', root, 'package'],
    { windowsHide: true });
  return readFile(archive);
}

function pnpmRegistryFixture({ version, tarball }, archive, changeMetadata) {
  const metadata = {
    name: 'pnpm', version,
    dist: { tarball, integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}` },
  };
  changeMetadata?.(metadata);
  const requested = [];
  const fetchRegistry = (url, { signal, redirect }) => {
    assert.ok(signal instanceof globalThis.AbortSignal);
    assert.equal(redirect, 'error');
    requested.push(url);
    const metadataUrl = 'https://registry.npmjs.org/pnpm/10.2.3';
    assert.ok(url === metadataUrl || url === tarball, url);
    return Promise.resolve(url === metadataUrl ? globalThis.Response.json(metadata) : new globalThis.Response(archive));
  };
  return { fetchRegistry, requested };
}

test('Windows pnpm installer verifies the tarball and appends tool paths after reading the version', async t => {
  const { installWindowsCiPnpm } = await import(windowsPnpmInstallerUrl.href);
  const fixture = await windowsPnpmFixture(t);
  await writeFile(join(fixture.root, 'package.json'), '{"packageManager":"pnpm@10.2.3"}');
  const archive = await makePnpmArchive(fixture.root, 'console.log("10.2.3");');
  const { fetchRegistry, requested } = pnpmRegistryFixture(fixture, archive);
  await installWindowsCiPnpm({ repositoryRoot: fixture.root, env: fixture.env, fetchRegistry });

  const toolRoot = join(fixture.env.RUNNER_TEMP, 'foundation-ci-pnpm');
  const cli = join(toolRoot, 'package', 'bin', 'pnpm.cjs');
  assert.deepEqual(requested, ['https://registry.npmjs.org/pnpm/10.2.3', fixture.tarball]);
  assert.deepEqual(await fixture.outputs(), [`existing-path\n${toolRoot}\n`, `existing=value\nnpm_execpath=${cli}\n`]);
  assert.equal(await readFile(join(toolRoot, 'pnpm.cmd'), 'ascii'),
    '@node "%~dp0package\\bin\\pnpm.cjs" %*\r\n@exit /b %errorlevel%\r\n');
});

test('Windows pnpm installer leaves tool paths untouched when an installation gate fails', async t => {
  const { installWindowsCiPnpm } = await import(windowsPnpmInstallerUrl.href);
  const cases = [
    { code: 'CI_PNPM_PIN_REQUIRED', packageManager: 'pnpm@^10.2.3', requests: 0 },
    { code: 'CI_PNPM_REGISTRY_METADATA_INVALID', changeMetadata: metadata => { metadata.version = '10.2.4'; }, requests: 1 },
    { code: 'CI_PNPM_INTEGRITY_MISMATCH', changeMetadata: metadata => { metadata.dist.integrity = 'sha512-invalid'; }, verifyBeforeExtraction: true },
    { code: 'CI_PNPM_EXTRACT_FAILED', invalidArchive: true },
    { code: 'CI_PNPM_VERSION_MISMATCH', cliSource: 'console.log("10.2.4");' },
    { code: 'CI_PNPM_VERSION_MISMATCH', cliSource: 'console.log("10.2.3"); process.exitCode = 17;' },
  ];
  for (const { code, packageManager = 'pnpm@10.2.3', changeMetadata, requests = 2, verifyBeforeExtraction, invalidArchive, cliSource = 'console.log("10.2.3");' } of cases) {
    const fixture = await windowsPnpmFixture(t);
    await writeFile(join(fixture.root, 'package.json'), JSON.stringify({ packageManager }));
    const archive = invalidArchive ? 'not a tarball' : await makePnpmArchive(fixture.root, cliSource);
    const { fetchRegistry, requested } = pnpmRegistryFixture(fixture, archive, changeMetadata);
    await assert.rejects(installWindowsCiPnpm({ repositoryRoot: fixture.root, env: fixture.env, fetchRegistry }), { message: code });
    assert.equal(requested.length, requests, code);
    assert.deepEqual(await fixture.outputs(), ['existing-path\n', 'existing=value\n'], code);
    if (verifyBeforeExtraction) {
      await assert.rejects(lstat(join(fixture.env.RUNNER_TEMP, 'foundation-ci-pnpm', 'package')), { code: 'ENOENT' });
    }
  }
});

test('each CI platform runs the full script suite once after restoring the current build in an independent job', async () => {
  const { jobs } = await readWorkflow(ciWorkflowUrl);
  for (const [platform, runner, producer, command] of [
    ['Linux', 'ubuntu-24.04', 'verify', '--restore-build'],
    ['Windows', 'windows-2025', 'verify-windows', '--restore-linux-build'],
  ]) {
    const scripts = jobs[`verify-${platform.toLowerCase()}-scripts`];
    assert.equal(scripts?.name, `${runner} / Node.js 24 / script tests`);
    assert.equal(scripts['runs-on'], runner);
    assert.equal(scripts.needs, undefined);
    assert.equal(scripts.strategy, undefined);
    assert.deepEqual(scripts.permissions, { contents: 'read', actions: 'read' });
    assert.deepEqual(scripts.env, { FORGE_CHECK_TEST_WORKERS: '1' });
    const coverage = jobs[producer].steps;
    const restore = coverage.find(step => step.run === `pnpm check:ci ${command} tmp/ci-build`);
    assert.ok(restore);
    const restoreEnv = { ...restore.env };
    if (platform === 'Linux') {
      const buildWorkers = jobs['build-linux'].env.FORGE_CHECK_TEST_WORKERS;
      assert.equal(jobs[producer].env.FORGE_CHECK_TEST_WORKERS, buildWorkers);
      restoreEnv.FORGE_CHECK_TEST_WORKERS = buildWorkers;
    }
    assert.deepEqual(scripts.steps, [
      ...coverage.slice(0, coverage.indexOf(restore)),
      { ...restore, name: `Restore Linux build for ${platform} scripts`, env: restoreEnv },
      { name: `Run required ${platform} script tests`, run: 'pnpm test:scripts' },
    ]);
    for (const step of scripts.steps) assert.equal(step.if, undefined);
  }
  const commands = Object.values(jobs).flatMap(job => job.steps).filter(step => step.run?.includes('pnpm test:scripts'));
  assert.equal(commands.length, 2);
});

test('keeps Node 24 and requires common gates plus complete per-platform coverage without App credentials', async () => {
  const [workflow, source] = await Promise.all([
    readWorkflow(ciWorkflowUrl),
    readFile(ciWorkflowUrl, 'utf8'),
  ]);

  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.jobs.verify.strategy.matrix['node-version'], [24]);
  assert.deepEqual(workflow.jobs.verify.strategy.matrix.os, ['ubuntu-24.04']);
  assert.deepEqual(workflow.jobs.verify.strategy.matrix.shard, [1, 2, 3]);
  assert.equal(workflow.jobs.verify.strategy.matrix.include, undefined);
  assert.equal(workflow.jobs.verify.needs, undefined);
  const builder = workflow.jobs['build-linux'];
  assert.equal(builder['runs-on'], 'ubuntu-24.04');
  const stage = builder.steps.find(step => step.run === 'pnpm check:ci --stage-build tmp/ci-build');
  const share = builder.steps.find(step => step.uses === 'actions/upload-artifact@v7');
  assert.ok(builder.steps.findIndex(step => step.run === 'pnpm build') < builder.steps.indexOf(stage));
  assert.ok(builder.steps.indexOf(stage) < builder.steps.indexOf(share));
  assert.equal(share.name, 'Upload prepared coverage build');
  assert.equal(share.with.name, 'ubuntu-24.04-ci-build-${{ github.run_attempt }}');
  assert.equal(share.with['retention-days'], 1);
  const steps = workflow.jobs.verify.steps;
  const linuxInstall = steps.find(step => step.run === 'pnpm install --frozen-lockfile');
  const linuxBuild = steps.find(step => step.id === 'prepared-build');
  const linuxPreparedDownload = steps.find(step => step.with?.path === 'tmp/ci-build');
  const linuxRestore = steps.find(step => step.run === 'pnpm check:ci --restore-build tmp/ci-build');
  assert.ok(linuxInstall && linuxBuild && linuxPreparedDownload && linuxRestore);
  assert.equal(linuxBuild.run, 'node scripts/ci/ci-coverage-jobs.mjs wait-build');
  assert.deepEqual(linuxBuild.env, { GH_TOKEN: '${{ github.token }}' });
  assert.equal(linuxPreparedDownload.name, 'Download prepared Linux build (attempt ${{ steps.prepared-build.outputs.attempt }})');
  assert.deepEqual(linuxPreparedDownload.with, { name: 'ubuntu-24.04-ci-build-${{ steps.prepared-build.outputs.attempt }}', path: 'tmp/ci-build' });
  assert.deepEqual(linuxRestore.env, { FORGE_CI_LINUX_BUILD_ATTEMPT: '${{ steps.prepared-build.outputs.attempt }}' });
  assert.equal(steps.some((step) => step.run === 'pnpm build'), false);
  const linuxCoverage = steps.find(step => step.run === 'pnpm check:ci --coverage-shard ${{ matrix.shard }}/${{ env.FORGE_CI_LINUX_SHARDS }}');
  assert.ok(linuxCoverage);
  const linuxOrder = [linuxInstall, linuxBuild, linuxPreparedDownload, linuxRestore, linuxCoverage].map(step => steps.indexOf(step));
  assert.deepEqual(linuxOrder, linuxOrder.toSorted((a, b) => a - b));
  const windows = workflow.jobs['verify-windows'];
  assert.equal(windows['runs-on'], 'windows-2025');
  assert.equal(windows.needs, undefined);
  assert.deepEqual(windows.permissions, { contents: 'read', actions: 'read' });
  assert.deepEqual(windows.strategy.matrix.shard, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(Number(workflow.env.FORGE_CI_WINDOWS_SHARDS), windows.strategy.matrix.shard.length);
  assert.ok(windows.strategy.matrix.shard.includes(Number(workflow.env.FORGE_CI_WINDOWS_MERGE_INDEX)));
  assert.equal(windows.strategy['fail-fast'], false);
  assert.equal(windows.steps.find(step => step.uses === 'actions/setup-node@v6').with['node-version'], '${{ env.FORGE_CI_NODE_VERSION }}');
  const windowsCoverage = windows.steps.find(step => step.run === 'pnpm check:ci --coverage-shard ${{ matrix.shard }}/${{ env.FORGE_CI_WINDOWS_SHARDS }}');
  assert.equal(windowsCoverage.env.FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS, '1');
  assert.equal(windowsCoverage.env.FORGE_CI_WINDOWS_MERGE_WEIGHT, undefined);
  assert.equal(windows.steps.some(step => step.run === 'pnpm build'), false);
  const prepared = windows.steps.find(step => step.id === 'prepared-build');
  const preparedDownload = windows.steps.find(step => step.uses === 'actions/download-artifact@v8' && step.with.path === 'tmp/ci-build');
  const restoreWindows = windows.steps.find(step => step.run === 'pnpm check:ci --restore-linux-build tmp/ci-build');
  assert.equal(prepared?.run, 'node scripts/ci/ci-coverage-jobs.mjs wait-build');
  assert.deepEqual(prepared.env, { GH_TOKEN: '${{ github.token }}' });
  assert.equal(preparedDownload.with.name, 'ubuntu-24.04-ci-build-${{ steps.prepared-build.outputs.attempt }}');
  assert.equal(preparedDownload.name, 'Download prepared Linux build (attempt ${{ steps.prepared-build.outputs.attempt }})');
  assert.deepEqual(restoreWindows.env, { FORGE_CI_LINUX_BUILD_ATTEMPT: '${{ steps.prepared-build.outputs.attempt }}' });
  assert.ok(windows.steps.indexOf(prepared) < windows.steps.indexOf(preparedDownload));
  assert.ok(windows.steps.indexOf(preparedDownload) < windows.steps.indexOf(restoreWindows));
  assert.ok(windows.steps.indexOf(restoreWindows) < windows.steps.indexOf(windowsCoverage));
  assert.equal(restoreWindows.if, undefined);
  const upload = windows.steps.find(step => step.uses === 'actions/upload-artifact@v7' && step.with.path === 'tmp/ci-shards/');
  const consumers = workflow.jobs['verify-windows-consumers'];
  assert.equal(consumers?.['runs-on'], windows['runs-on']);
  assert.equal(consumers.needs, undefined);
  assert.deepEqual(consumers.permissions, { contents: 'read', actions: 'read' });
  assert.deepEqual(consumers.env, { FORGE_CHECK_TEST_WORKERS: '1' });
  const ownBuild = consumers.steps.find(step => step.run === 'pnpm build');
  const consumerBuild = consumers.steps.find(step => step.uses === 'actions/download-artifact@v8');
  const remainder = consumers.steps.find(step => step.run === 'pnpm check:ci --windows-consumer-remainder tmp/ci-build');
  assert.ok(ownBuild && !ownBuild.if && consumerBuild && !consumerBuild.if && remainder && !remainder.if);
  assert.equal(consumerBuild.with.name, preparedDownload.with.name);
  assert.equal(consumerBuild.name, preparedDownload.name);
  assert.ok(consumers.steps.indexOf(ownBuild) < consumers.steps.indexOf(consumerBuild));
  assert.ok(consumers.steps.indexOf(consumerBuild) < consumers.steps.indexOf(remainder));
  assert.deepEqual(remainder.env, { ...restoreWindows.env, FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS: '1' });
  assert.equal(remainder['continue-on-error'], undefined);
  assert.equal(windows.steps.some(step => step.run?.includes('--windows-consumer-remainder')), false);
  assert.equal(consumers.steps.at(-1), remainder);
  const types = workflow.jobs['verify-windows-types'];
  assert.equal(types?.name, 'windows-2025 / Node.js 24 / native build and types');
  assert.equal(types['runs-on'], consumers['runs-on']);
  assert.equal(types.needs, undefined);
  assert.equal(types.if, undefined);
  assert.equal(types['continue-on-error'], undefined);
  assert.deepEqual(types.permissions, consumers.permissions);
  assert.deepEqual(types.env, consumers.env);
  assert.deepEqual(types.steps, [
    ...consumers.steps.slice(0, -1),
    { name: 'Compare native Windows build before typecheck', run: 'pnpm check:ci --compare-windows-build tmp/ci-build',
      env: remainder.env },
    { name: 'Typecheck the verified Windows build', run: 'pnpm typecheck:built' },
  ]);
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.equal(upload.with['include-hidden-files'], true);
  assert.equal(upload.with.path, 'tmp/ci-shards/');
  assert.equal(upload.with['retention-days'], 1);
  const wait = windows.steps.find(step => step.id === 'coverage-siblings');
  const collect = windows.steps.find(step => step.with?.pattern === 'windows-2025-coverage-*');
  const localPart = windows.steps.find(step => step.name === 'Include current Windows coverage part');
  const windowsMerge = windows.steps.find(step => step.name === 'Merge Windows coverage');
  const mergerShard = '${{ env.FORGE_CI_WINDOWS_MERGE_INDEX }}/${{ env.FORGE_CI_WINDOWS_SHARDS }}';
  assert.equal(wait.run, `node scripts/ci/ci-coverage-jobs.mjs wait ${mergerShard}`);
  assert.deepEqual(wait.env, { GH_TOKEN: '${{ github.token }}' });
  assert.ok(localPart, 'the merge must accept the current job part before it is listed for artifact download');
  for (const step of [wait, collect, localPart, windowsMerge]) assert.equal(step.if, 'matrix.shard == fromJSON(env.FORGE_CI_WINDOWS_MERGE_INDEX)');
  assert.ok(windows.steps.indexOf(windowsCoverage) < windows.steps.indexOf(upload));
  assert.ok(windows.steps.indexOf(upload) < windows.steps.indexOf(wait));
  assert.ok(windows.steps.indexOf(wait) < windows.steps.indexOf(collect));
  assert.ok(windows.steps.indexOf(collect) < windows.steps.indexOf(localPart));
  assert.ok(windows.steps.indexOf(localPart) < windows.steps.indexOf(windowsMerge));
  assert.equal(collect.with['merge-multiple'], true);
  for (const key of ['run-id', 'repository', 'github-token']) assert.equal(collect.with[key], undefined);
  assert.equal(windowsMerge.run, `pnpm check:ci --merge ${collect.with.path}`);
  assert.deepEqual(windowsMerge.env, { FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS: '1',
    FORGE_CI_EXPECTED_SHARD_ATTEMPTS: '${{ steps.coverage-siblings.outputs.attempts }}' });
  const gates = workflow.jobs['verify-gates'];
  assert.deepEqual(gates.strategy.matrix.os, ['ubuntu-24.04', 'windows-2025']);
  assert.equal(gates['runs-on'], '${{ matrix.os }}');
  const gate = gates.steps.find(step => step.run === 'pnpm check:ci --gates');
  const windowsGate = gates.steps.find(step => step.run === 'pnpm check:ci --gates-from-linux tmp/ci-build');
  const gateBuild = gates.steps.find(step => step.uses === 'actions/download-artifact@v8');
  assert.equal(gate.if, "matrix.os != 'windows-2025'");
  assert.deepEqual(gate.env, { FORGE_CI_DISTRIBUTED_LINUX_CHECKS: '1' });
  assert.equal(windowsGate?.if, "matrix.os == 'windows-2025'");
  assert.deepEqual(windowsGate.env, { ...restoreWindows.env, FORGE_CI_DISTRIBUTED_WINDOWS_CHECKS: '1',
    FORGE_CI_DISTRIBUTED_WINDOWS_LINT: '1', FORGE_CI_WINDOWS_CORE_CONSUMERS: '1' });
  const lint = workflow.jobs['verify-windows-lint'];
  assert.equal(lint.name, 'windows-2025 / Node.js 24 / lint');
  assert.equal(lint['runs-on'], windows['runs-on']);
  assert.equal(lint.needs, undefined);
  assert.deepEqual(lint.permissions, windows.permissions);
  assert.deepEqual(lint.env, { FORGE_CHECK_TEST_WORKERS: '1' });
  assert.deepEqual(lint.steps, [
    ...windows.steps.slice(0, windows.steps.indexOf(restoreWindows)),
    { ...restoreWindows, name: 'Restore Linux build for Windows lint' },
    { name: 'Run required Windows lint', run: 'pnpm lint' },
  ]);
  assert.equal(gateBuild.with.name, preparedDownload.with.name);
  assert.equal(gateBuild.name, preparedDownload.name);
  assert.ok(gates.steps.indexOf(gateBuild) < gates.steps.indexOf(windowsGate));
  assert.equal(workflow.jobs.merge, undefined);
  assert.deepEqual(workflow.jobs.verify.permissions, { contents: 'read', actions: 'read' });
  assert.equal(Number(workflow.env.FORGE_CI_LINUX_SHARDS), workflow.jobs.verify.strategy.matrix.shard.length);
  assert.ok(workflow.jobs.verify.strategy.matrix.shard.includes(Number(workflow.env.FORGE_CI_LINUX_MERGE_INDEX)));
  const linuxMergerShard = '${{ env.FORGE_CI_LINUX_MERGE_INDEX }}/${{ env.FORGE_CI_LINUX_SHARDS }}';
  const linuxWait = steps.find(step => step.id === 'coverage-siblings');
  const linuxUpload = steps.find(step => step.uses === 'actions/upload-artifact@v7');
  const combine = steps.find(step => step.name === 'Merge Linux coverage');
  assert.doesNotMatch(source, /FORGE_CI_REUSE_COVERAGE_BUILD/u);
  const download = steps.find(step => step.uses === 'actions/download-artifact@v8' && step.with.path === 'tmp/ci-merge-shards');
  const linuxLocalPart = steps.find(step => step.name === 'Include current Linux coverage part');
  for (const step of [linuxWait, download, linuxLocalPart, combine])
    assert.equal(step.if, 'matrix.shard == fromJSON(env.FORGE_CI_LINUX_MERGE_INDEX)');
  assert.equal(linuxWait.run, `node scripts/ci/ci-coverage-jobs.mjs wait-linux ${linuxMergerShard}`);
  assert.deepEqual(linuxWait.env, { GH_TOKEN: '${{ github.token }}' });
  assert.equal(combine.run, 'pnpm check:ci --merge tmp/ci-merge-shards');
  assert.deepEqual(combine.env, { FORGE_CI_EXPECTED_SHARD_ATTEMPTS: '${{ steps.coverage-siblings.outputs.attempts }}' });
  assert.equal(download.with.pattern, 'ubuntu-24.04-coverage-*');
  for (const key of ['run-id', 'repository', 'github-token']) assert.equal(download.with[key], undefined);
  assert.equal(download.with['merge-multiple'], true);
  assert.ok(steps.indexOf(linuxUpload) < steps.indexOf(linuxWait));
  assert.ok(steps.indexOf(linuxWait) < steps.indexOf(download));
  assert.ok(steps.indexOf(download) < steps.indexOf(linuxLocalPart));
  assert.ok(steps.indexOf(linuxLocalPart) < steps.indexOf(combine));
  const complete = workflow.jobs.complete;
  assert.deepEqual(complete.needs, ['build-linux', 'verify-gates', 'verify', 'verify-windows', 'verify-windows-consumers',
    'verify-windows-types', 'verify-windows-lint', 'verify-linux-scripts', 'verify-windows-scripts']);
  assert.equal(complete.if, '${{ always() }}');
  assert.equal(complete['runs-on'], 'ubuntu-24.04');
  assert.equal(complete.steps[0].run.trim(), complete.needs.map(name => `test '\${{ needs.${name}.result }}' = success`).join('\n'));
  assert.deepEqual(complete.permissions, { contents: 'read', actions: 'read' });
  assert.equal(complete.steps.at(-1).run, `node scripts/ci/ci-coverage-jobs.mjs verify ${mergerShard} ${linuxMergerShard}`);
  assert.deepEqual(complete.steps.at(-1).env, { GH_TOKEN: '${{ github.token }}' });
  for (const name of complete.needs) {
    const job = workflow.jobs[name];
    assert.equal(job.if, undefined);
    assert.equal(job['continue-on-error'], undefined);
    assert.equal(job.steps.find(step => step.uses === 'actions/setup-node@v6').with['node-version'], '${{ env.FORGE_CI_NODE_VERSION }}');
    assert.ok(job.steps.some(step => step.run === 'pnpm install --frozen-lockfile'));
  }
  assert.doesNotMatch(source, /continue-on-error|--no-coverage|--passWithNoTests/u);
  assert.doesNotMatch(source, /RELEASE_APP_|create-github-app-token|permission-contents|permission-pull-requests/u);
});

test('preserves push and manual release routes without approval or retry workarounds', async () => {
  const [workflow, source] = await Promise.all([
    readWorkflow(releaseWorkflowUrl),
    readFile(releaseWorkflowUrl, 'utf8'),
  ]);

  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.deepEqual(workflow.on.workflow_dispatch?.inputs?.['validation-only'], {
    description: 'Run full validation without publishing or changing tags', type: 'boolean', default: false,
  });
  assert.equal(workflow.jobs.release.environment, 'npm');
  assert.equal(workflow.jobs.release.if,
    "github.event_name == 'push' || github.ref == 'refs/heads/main' || inputs.validation-only");
  const manual = releaseSteps(workflow).filter(step => [
    'node ./scripts/release/verify-prerelease-versions.mjs', 'pnpm release:next', 'git push origin --tags',
  ].includes(step.run));
  assert.equal(manual.length, 3);
  for (const step of manual) assert.equal(step.if, "github.event_name == 'workflow_dispatch' && !inputs.validation-only");
  const validation = releaseSteps(workflow).find(step => step.name === 'Validate release without publishing');
  assert.equal(validation.if, "github.event_name == 'workflow_dispatch' && inputs.validation-only");
  assert.match(validation.run, /^pnpm check:full\npnpm check\n/u);
  // 三个入口必须共用pnpm lifecycle；exec的PATH不同，不能复用run产生的严格环境收据。
  assert.equal(validation.run.trim(), 'pnpm check:full\npnpm check\npnpm run check:receipt');
  const manifest = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts['check:receipt'],
    'node --input-type=module -e "import { assertFullCheckReceipt } from \'./scripts/check/check-release-gate.mjs\'; await assertFullCheckReceipt(process.cwd());"');
  assert.doesNotMatch(source, /reopen|close.*pull request|skip ci|skip-ci|sleep|auto-approve/iu);
});

test('Release keeps the measured Node patch and records runner resources before validation', async () => {
  const workflow = await readWorkflow(releaseWorkflowUrl);
  const steps = releaseSteps(workflow);
  assert.equal(workflow.jobs.release['runs-on'], 'ubuntu-latest');
  assert.equal(steps.find(step => step.uses === 'actions/setup-node@v7').with['node-version'], '24.22.2');
  const resources = steps.find(step => step.name === 'Record runner resources');
  assert.ok(resources);
  assert.ok(steps.indexOf(resources) < steps.findIndex(step => step.run === 'pnpm install --frozen-lockfile'));
});

test('pushes package tags for manual and action-driven releases', async () => {
  const workflow = await readFile(releaseWorkflowUrl, 'utf8');

  assert.match(workflow, /run: git push origin --tags/u);
  assert.doesNotMatch(workflow, /git push --follow-tags/u);
  assert.match(workflow, /push-git-tags: true/u);
  assert.match(workflow, /create-github-releases: true/u);
  assert.match(workflow, /pnpm\/action-setup@v6/u);
});

test('runs pnpm setup on the supported GitHub Actions runtime', async () => {
  const workflows = await Promise.all([
    readFile(ciWorkflowUrl, 'utf8'),
    readFile(releaseWorkflowUrl, 'utf8'),
  ]);

  for (const workflow of workflows) {
    assert.match(workflow, /pnpm\/action-setup@v6/u);
    assert.doesNotMatch(workflow, /pnpm\/action-setup@v4/u);
  }
});

test('main push reports first-publish state and stable publishing enforces the hard gate', async () => {
  const [workflow, publishIfNeeded] = await Promise.all([
    readFile(releaseWorkflowUrl, 'utf8'),
    readFile(publishIfNeededUrl, 'utf8'),
  ]);
  const statusIndex = workflow.indexOf('node ./scripts/release/report-first-publish.mjs');
  const changesetsIndex = workflow.indexOf('uses: changesets/action@v2');
  assert.ok(statusIndex >= 0);
  assert.ok(changesetsIndex > statusIndex);
  assert.match(workflow.slice(Math.max(0, statusIndex - 100), statusIndex + 100), /continue-on-error: true/u);
  assert.match(publishIfNeeded, /assertTrustedPublishingReady\(states\)/u);
});

test('documents main-push automation and the first-package exception', async () => {
  const [workflow, runbook, agents] = await Promise.all([
    readFile(releaseWorkflowUrl, 'utf8'),
    readFile(releaseRunbookUrl, 'utf8'),
    readFile(agentsUrl, 'utf8'),
  ]);

  assert.match(workflow, /push:\s*\n\s*branches:\s*\n\s*- main/u);
  assert.match(workflow, /uses: changesets\/action@v2/u);
  assert.match(runbook, /## 自动发布总览/u);
  assert.match(runbook, /Version Packages/u);
  assert.match(runbook, /FIRST_PUBLISH_REQUIRED/u);
  assert.match(runbook, /NPM_TOKEN/u);
  assert.match(runbook, /首次创建的新 package/u);
  assert.match(runbook, /push.*main.*自动触发/u);
  assert.match(agents, /push to `main` automatically triggers/u);
  assert.match(agents, /FIRST_PUBLISH_REQUIRED/u);
  assert.match(agents, /`release:bootstrap` is only for brand-new npm packages/u);
});

test('documents and exposes the guarded new-package bootstrap command', async () => {
  const [packageJson, runbook] = await Promise.all([
    readFile(packageJsonUrl, 'utf8').then(JSON.parse),
    readFile(releaseRunbookUrl, 'utf8'),
  ]);

  assert.equal(
    packageJson.scripts['release:bootstrap'],
    'pnpm run check:full && node ./scripts/release/bootstrap-publish.mjs',
  );
  assert.match(runbook, /pnpm release:bootstrap/u);
  assert.match(runbook, /spawn\('pnpm\.cmd'.*shell: false/u);
  assert.match(runbook, /Automatic provenance generation not\s+supported/u);
});

test('exposes guarded release automation entry points', async () => {
  const packageJson = JSON.parse(await readFile(packageJsonUrl, 'utf8'));

  assert.equal(
    packageJson.scripts['release:configure-trusted-publishers'],
    'pnpm run check:full && node ./scripts/release/configure-trusted-publishers.mjs',
  );
  assert.equal(
    packageJson.scripts['release:dispatch-next'],
    'pnpm run check:full && node ./scripts/release/dispatch-release.mjs',
  );
  assert.equal(packageJson.scripts['release:status'], 'node ./scripts/release/release-status.mjs');
  assert.equal(packageJson.scripts['release:verify'], 'node ./scripts/release/verify-release.mjs');
  assert.equal(
    packageJson.scripts['release:request-next'],
    'pnpm run check:full && node ./scripts/release/request-next-release.mjs',
  );
});

test('discovers every public package in dependency-safe release order', async () => {
  const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const model = await discoverWorkspacePackageModel({ repositoryRoot });
  const indexes = new Map(model.packages.map(({ name }, index) => [name, index]));

  assert.ok(model.packages.length > 0);
  for (const packageValue of model.packages) {
    for (const dependency of packageValue.workspaceDependencies) {
      assert.ok(indexes.get(dependency) < indexes.get(packageValue.name));
    }
  }
});

test('keeps central package and release scripts free of package catalogues', async () => {
  const sources = await Promise.all(dataDrivenScriptUrls.map((url) => readFile(url, 'utf8')));

  for (const source of sources) {
    assert.doesNotMatch(source, /@openge\/forge-/u);
    assert.doesNotMatch(source, /releasePackageDirectories/u);
    assert.doesNotMatch(source, /https:\/\/registry\.npmjs\.org/u);
  }
});
test('version package automation refreshes the pnpm lockfile for exact workspace version changes', async () => {
  const packageJson = JSON.parse(await readFile(packageJsonUrl, 'utf8'));
  assert.equal(
    packageJson.scripts['version:packages'],
    'changeset version && pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts',
  );
});
