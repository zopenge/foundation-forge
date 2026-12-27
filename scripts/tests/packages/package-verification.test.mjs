import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setImmediate } from 'node:timers';
import test from 'node:test';

import {
  createConsumerConfiguration,
  createConsumerImportScript,
  createPnpmWorkspaceConfiguration,
  loadPackageVerification,
  verifyBrowserBoundaries,
} from '../../packages/package-verification.mjs';
import * as packageRunner from '../../packages/package-consumer-runner.mjs';

const { preparePackagesForPacking, runBounded, runCaptured, runConsumerChecks } = packageRunner;

test('consumer-only dependencies are explicit bounded package metadata', async context => {
  const value = await createPackage(context);
  const path = join(value.packageRoot, 'package.verify.json');
  await writeFile(path, JSON.stringify({ browserExports: ['.'], consumerDependencies: ['@example/provider'] }));
  assert.deepEqual((await loadPackageVerification(value)).consumerDependencies, ['@example/provider']);
  for (const consumerDependencies of ['provider', [''], ['a', 'a'], [value.name], ['../escape']]) {
    await writeFile(path, JSON.stringify({ browserExports: ['.'], consumerDependencies }));
    await assert.rejects(loadPackageVerification(value), /consumerDependencies/u);
  }
});

for (const hookFails of [false, true]) test(`package verification always removes its directory after the cleanup barrier${hookFails ? ' rejects' : ''}`, async context => {
  const base = resolve('tmp/tests'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'verification-cleanup-')), verificationRoot = join(root, 'verification');
  context.after(() => rm(root, { force: true, recursive: true }));
  let release, entered, primary;
  const barrier = new Promise(accept => { release = accept; });
  const ready = new Promise(accept => { entered = accept; });
  const hookFailure = new Error('cleanup barrier failed');
  const work = packageRunner.verifyLocalPackages({ repositoryRoot: root, verificationRoot,
    onBeforeCleanup: async (failure, hasFailure) => {
      assert.equal(hasFailure, true);
      primary = failure;
      await mkdir(verificationRoot, { recursive: true });
      await writeFile(join(verificationRoot, 'marker'), 'held');
      entered(true);
      await barrier;
      if (hookFails) throw hookFailure;
    },
  });
  const outcome = Promise.allSettled([work]);
  try {
    // 缺失工作区清单触发真实主体错误；清理门闩必须收到它，且自身失败不能跳过删除。
    assert.equal(await Promise.race([ready, outcome.then(() => false)]), true);
    assert.ok(primary instanceof Error);
    assert.equal(primary.code, 'ENOENT');
    assert.equal(await readFile(join(verificationRoot, 'marker'), 'utf8'), 'held');
  } finally { release(); await outcome; }
  await assert.rejects(work, error => hookFails
    ? error instanceof AggregateError && error.cause === primary && error.errors[0] === primary && error.errors[1] === hookFailure
    : error === primary);
  await assert.rejects(readdir(verificationRoot), error => error.code === 'ENOENT');
});

test('coverage worker metadata accepts only explicitly supported worker tiers', async context => {
  const value = await createPackage(context);
  const path = join(value.packageRoot, 'package.verify.json');
  for (const coverageWorkers of [1, 2, 4, 6, 8]) {
    await writeFile(path, JSON.stringify({ browserExports: ['.'], coverageWorkers }));
    assert.equal((await loadPackageVerification(value)).coverageWorkers, coverageWorkers);
  }
  for (const coverageWorkers of [0, 3, 16, 1.5, '2']) {
    await writeFile(path, JSON.stringify({ browserExports: ['.'], coverageWorkers }));
    await assert.rejects(loadPackageVerification(value), /coverageWorkers/u);
  }
});

test('packages without a lower explicit cap can use the approved shared worker tier', async context => {
  const value = await createPackage(context);
  assert.equal((await loadPackageVerification(value)).coverageWorkers, 8);
});

test('consumer smoke priority is optional and requires an existing smoke', async context => {
  const value = await createPackage(context, { files: { 'package-consumer/verify.mjs': 'export {};\n' } });
  const path = join(value.packageRoot, 'package.verify.json');
  await writeFile(path, JSON.stringify({ browserExports: ['.'], consumerSmokePriority: 1 }));
  assert.equal((await loadPackageVerification(value)).consumerSmokePriority, 1);
  for (const priority of [0, -1, 0.5, '1', null]) {
    await writeFile(path, JSON.stringify({ browserExports: ['.'], consumerSmokePriority: priority }));
    await assert.rejects(loadPackageVerification(value), /consumerSmokePriority/u);
  }
  await rm(join(value.packageRoot, 'package-consumer', 'verify.mjs'));
  await writeFile(path, JSON.stringify({ browserExports: ['.'], consumerSmokePriority: 1 }));
  await assert.rejects(loadPackageVerification(value), /consumerSmokePriority/u);
});

test('coverage shard weights are package-owned hints with existing bounded test-file paths', async context => {
  const value = await createPackage(context, { files: { 'tests/slow.test.ts': 'export {};\n' } });
  const path = join(value.packageRoot, 'package.verify.json');
  const coverageShardWeights = { 'tests/slow.test.ts': 900 };
  const linuxCiCoverageShardWeights = { 'tests/slow.test.ts': 500 };
  const windowsCoverageShardWeights = { 'tests/slow.test.ts': 700 };
  await writeFile(path, JSON.stringify({ browserExports: ['.'], coverageShardWeights, linuxCiCoverageShardWeights, windowsCoverageShardWeights }));
  const verification = await loadPackageVerification(value);
  assert.deepEqual(verification.coverageShardWeights, coverageShardWeights);
  assert.deepEqual(verification.linuxCiCoverageShardWeights, linuxCiCoverageShardWeights);
  assert.deepEqual(verification.windowsCoverageShardWeights, windowsCoverageShardWeights);
  for (const weightField of ['coverageShardWeights', 'linuxCiCoverageShardWeights', 'windowsCoverageShardWeights']) {
    for (const hints of [[], { '../outside.test.ts': 1 }, { 'tests/missing.test.ts': 1 },
      { 'tests/slow.test.ts': 0 }, { 'tests/slow.test.ts': -1 }, { 'tests/slow.test.ts': '1' }]) {
      await writeFile(path, JSON.stringify({ browserExports: ['.'], [weightField]: hints }));
      await assert.rejects(loadPackageVerification(value), new RegExp(weightField, 'u'));
    }
  }
});

test('Windows serial coverage accepts only distinct existing test files owned by the package', async context => {
  const value = await createPackage(context, { files: { 'tests/native.test.ts': 'export {};\n' } });
  const path = join(value.packageRoot, 'package.verify.json');
  const selected = ['tests/native.test.ts'];
  await writeFile(path, JSON.stringify({ browserExports: ['.'], windowsSerialCoverageTests: selected }));
  assert.deepEqual((await loadPackageVerification(value)).windowsSerialCoverageTests, selected);
  await writeFile(path, JSON.stringify({ browserExports: ['.'], windowsSerialCoverageTests: selected,
    windowsFastSerialCoverageTests: ['tests/other.test.ts'] }));
  await assert.rejects(loadPackageVerification(value), /windowsFastSerialCoverageTests/u);
  for (const invalid of [[], [...selected, ...selected], ['tests/*.test.ts'], ['tests/../native.test.ts'], ['tests/missing.test.ts']]) {
    await writeFile(path, JSON.stringify({ browserExports: ['.'], windowsSerialCoverageTests: invalid }));
    await assert.rejects(loadPackageVerification(value), /windowsSerialCoverageTests/u);
  }
});

test('documentation links reject missing local targets and accept present targets', async (context) => {
  assert.equal(typeof packageRunner.verifyDocumentationLinks, 'function');
  await mkdir(join('tmp', 'tests'), { recursive: true });
  const root = await mkdtemp(join('tmp', 'tests', 'documentation-links-'));
  context.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(join(root, 'README.md'), '[target](./target.md)\n');
  await assert.rejects(packageRunner.verifyDocumentationLinks(root), /missing local target/u);
  await writeFile(join(root, 'target.md'), '# Target\n');
  await packageRunner.verifyDocumentationLinks(root);
});

const createPackage = async (context, {
  bins = [],
  browserExports = ['.'],
  files = { 'dist/index.js': 'export const value = 1;\n' },
  name = '@example/package',
  packageConsumer = false,
} = {}) => {
  const fixtureBase = resolve('tmp/tests'); await mkdir(fixtureBase, { recursive: true });
  const packageRoot = await mkdtemp(join(fixtureBase, 'foundation-forge-package-'));
  context.after(() => rm(packageRoot, { force: true, recursive: true }));
  for (const [relativePath, contents] of Object.entries(files)) {
    const path = join(packageRoot, relativePath);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, contents);
  }
  const exports = [
    {
      importTarget: './dist/index.js',
      specifier: name,
      subpath: '.',
      typesTarget: './dist/index.d.ts',
    },
  ];
  await writeFile(join(packageRoot, 'package.verify.json'), JSON.stringify({ browserExports }));
  if (packageConsumer) {
    await mkdir(join(packageRoot, 'package-consumer'), { recursive: true });
    await writeFile(join(packageRoot, 'package-consumer', 'verify.mjs'), 'export {};\n');
  }
  return { bins, exports, name, packageRoot, version: '1.0.0', workspaceDependencies: [] };
};

test('documentation links skip only the repository root persistent state directory', async context => {
  const { packageRoot: root } = await createPackage(context);
  const persistent = join(root, process.platform === 'win32' ? 'STATE' : 'state');
  await mkdir(persistent);
  await writeFile(join(persistent, 'retained.md'), '[deployment route](./route-only)\n');
  await packageRunner.verifyDocumentationLinks(root);
  const source = join(root, 'packages/example/src/state');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'README.md'), '[target](./target.md)\n');
  await assert.rejects(packageRunner.verifyDocumentationLinks(root), /packages\/example\/src\/state\/README\.md links to missing local target/u);
  await writeFile(join(source, 'target.md'), '# Target\n');
  await packageRunner.verifyDocumentationLinks(root);
});

test('loads explicit browser exports and discovers an adjacent consumer smoke', async (context) => {
  const packageValue = await createPackage(context, { packageConsumer: true });

  const verification = await loadPackageVerification(packageValue);

  assert.deepEqual(verification.browserExports, ['.']);
  assert.equal(verification.consumerScript, join(packageValue.packageRoot, 'package-consumer', 'verify.mjs'));
});

test('rejects missing verification metadata and unknown browser exports', async (context) => {
  const packageValue = await createPackage(context);
  await rm(join(packageValue.packageRoot, 'package.verify.json'));
  await assert.rejects(loadPackageVerification(packageValue), /package\.verify\.json/u);

  await writeFile(
    join(packageValue.packageRoot, 'package.verify.json'),
    JSON.stringify({ browserExports: ['./browser'] }),
  );
  await assert.rejects(loadPackageVerification(packageValue), /unknown browser export/u);
});

test('requires a consumer smoke for packages that expose a binary', async (context) => {
  const packageValue = await createPackage(context, {
    bins: [{ name: 'example', target: './dist/cli.js' }],
  });

  await assert.rejects(loadPackageVerification(packageValue), /binary.*consumer smoke/u);
});

test('rejects direct and transitive Node-only imports from browser exports', async (context) => {
  const direct = await createPackage(context, {
    files: { 'dist/index.js': "import 'node:fs';\n" },
  });
  direct.verification = await loadPackageVerification(direct);
  await assert.rejects(verifyBrowserBoundaries([direct]), /node:fs/u);

  const core = await createPackage(context, {
    files: { 'dist/index.js': "import 'ws';\n" },
    name: '@example/core',
  });
  const provider = await createPackage(context, {
    files: { 'dist/index.js': "import '@example/core';\n" },
    name: '@example/provider',
  });
  core.verification = await loadPackageVerification(core);
  provider.verification = await loadPackageVerification(provider);
  await assert.rejects(verifyBrowserBoundaries([core, provider]), /ws/u);
});

test('generates exact dependencies and overrides for every discovered package', () => {
  const packages = [
    { name: '@example/core', version: '1.0.0' },
    { name: '@example/provider', version: '2.0.0-rc.1' },
  ];
  const references = new Map([
    ['@example/core', 'file:../packs/core.tgz'],
    ['@example/provider', 'file:../packs/provider.tgz'],
  ]);

  assert.deepEqual(createConsumerConfiguration({ packages, references }), {
    dependencies: {
      '@example/core': 'file:../packs/core.tgz',
      '@example/provider': 'file:../packs/provider.tgz',
    },
    overrides: {
      '@example/core': 'file:../packs/core.tgz',
      '@example/provider': 'file:../packs/provider.tgz',
    },
  });
});

test('generates imports for every public export without a package catalogue', () => {
  const packages = [
    {
      exports: [
        { specifier: '@example/provider/browser' },
        { specifier: '@example/provider/node' },
      ],
      name: '@example/provider',
    },
    { exports: [{ specifier: '@example/core' }], name: '@example/core' },
  ];

  assert.equal(createConsumerImportScript(packages), [
    'await import("@example/core");',
    'await import("@example/provider/browser");',
    'await import("@example/provider/node");',
    "console.log('Clean package consumer imported every public entry.');",
    '',
  ].join('\n'));
});

test('preserves workspace policy while appending generated overrides', () => {
  assert.equal(createPnpmWorkspaceConfiguration('packages: []\nallowBuilds:\n  native: true\n', {
    '@example/core': 'file:../core.tgz',
  }), [
    'packages: []',
    'allowBuilds:',
    '  native: true',
    '',
    'overrides:',
    '  "@example/core": "file:../core.tgz"',
    '',
  ].join('\n'));
});

test('clean consumer uses isolated links and safe store imports while retaining caller policy', async context => {
  const value = await createPackage(context);
  const root = value.packageRoot, consumerRoot = join(root, 'consumer');
  await writeFile(join(root, '.npmrc'), 'verify-store-integrity=true\n');
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\nallowBuilds:\n  native: false\n');
  const env = { FIXTURE_INSTALL: 'explicit' };
  let installed = false;
  await packageRunner.runCleanPackageConsumer({ consumerRoot, model: { repositoryRoot: root, packages: [] },
    references: new Map(), env,
    testRun: { budget: { limit: 1 }, run: async () => ({ stdout: 'fixture imports' }) },
    install: async request => {
      installed = true; assert.equal(request.cwd, consumerRoot); assert.equal(request.env, env);
      const npmrc = await readFile(join(consumerRoot, '.npmrc'), 'utf8');
      assert.match(npmrc, /^verify-store-integrity=true$/mu);
      assert.match(npmrc, /^node-linker=isolated$/mu);
      assert.match(npmrc, /^package-import-method=auto$/mu);
      assert.match(await readFile(join(consumerRoot, 'pnpm-workspace.yaml'), 'utf8'), /allowBuilds:\n {2}native: false/u);
    },
  });
  assert.equal(installed, true);
});

test('removes stale build output before rebuilding packages for packing', async (context) => {
  const { packageRoot } = await createPackage(context, { files: {} });
  await mkdir(join(packageRoot, 'dist'), { recursive: true });
  await writeFile(join(packageRoot, 'dist', 'stale.js'), 'stale\n');

  await preparePackagesForPacking({
    build: async () => {
      await assert.rejects(readdir(join(packageRoot, 'dist')), { code: 'ENOENT' });
      await mkdir(join(packageRoot, 'dist'), { recursive: true });
      await writeFile(join(packageRoot, 'dist', 'fresh.js'), 'fresh\n');
    },
    model: { packages: [{ packageRoot }] },
  });

  assert.deepEqual(await readdir(join(packageRoot, 'dist')), ['fresh.js']);
});

test('bounded package work preserves order and drains active jobs after failure', async () => {
  assert.equal(typeof runBounded, 'function');
  const pending = () => {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const gates = [pending(), pending(), pending()];
  const started = [pending(), pending(), pending()];
  const jobs = [];
  let active = 0;
  let peak = 0;
  const work = runBounded(['first', 'second', 'third'], 2, async (name, index) => {
    jobs.push(name);
    active += 1;
    peak = Math.max(peak, active);
    started[index].resolve();
    try { return await gates[index].promise; }
    finally { active -= 1; }
  });
  await Promise.all([started[0].promise, started[1].promise]);
  assert.deepEqual(jobs, ['first', 'second']);
  gates[1].resolve('second-result');
  await started[2].promise;
  gates[0].resolve('first-result');
  gates[2].resolve('third-result');
  assert.deepEqual(await work, ['first-result', 'second-result', 'third-result']);
  assert.equal(peak, 2);

  const secondStarted = pending();
  const finishSecond = pending();
  let secondFinished = false;
  const failed = runBounded(['first', 'second', 'never'], 2, async (name) => {
    jobs.push(name);
    if (name === 'first') {
      await secondStarted.promise;
      throw new Error('first failed');
    }
    secondStarted.resolve();
    await finishSecond.promise;
    secondFinished = true;
    return name;
  });
  await secondStarted.promise;
  await new Promise((resolve) => setImmediate(resolve));
  finishSecond.resolve();
  await assert.rejects(failed, /first failed/u);
  assert.deepEqual(jobs.slice(3), ['first', 'second']);
  assert.equal(secondFinished, true);

  const laterFailure = pending();
  const concurrentFailures = runBounded(['first', 'second'], 2, async (name) => {
    if (name === 'first') throw new Error('first failure');
    await laterFailure.promise;
    throw new Error('later failure');
  });
  await new Promise((resolve) => setImmediate(resolve));
  laterFailure.resolve();
  await assert.rejects(concurrentFailures, /first failure/u);
});

test('captured package commands retain success and failure output', async () => {
  assert.equal(typeof runCaptured, 'function');
  const output = await runCaptured(process.execPath,
    ['-e', "process.stdout.write('packed\\n')"], { cwd: process.cwd() });
  assert.equal(output, 'packed');
  await assert.rejects(runCaptured(process.execPath,
    ['-e', "process.stderr.write('invalid tarball\\n'); process.exit(7)"],
    { cwd: process.cwd() }), /status 7[\s\S]*invalid tarball/u);
});

test('consumer imports and smokes start together and drain on failure', async () => {
  assert.equal(typeof runConsumerChecks, 'function');
  let finishSmoke;
  const smokeDone = new Promise((resolve) => { finishSmoke = resolve; });
  const started = [];
  const work = runConsumerChecks({
    importCheck: async () => { started.push('imports'); throw new Error('import failed'); },
    smokeChecks: async () => { started.push('smokes'); await smokeDone; },
  });
  assert.deepEqual(started, ['imports', 'smokes']);
  let settled = false;
  work.catch(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  finishSmoke();
  await assert.rejects(work, /import failed/u);
  assert.equal(settled, true);

  let smokeStarted = false;
  await assert.rejects(runConsumerChecks({
    importCheck: () => { throw new Error('synchronous import failure'); },
    smokeChecks: async () => { smokeStarted = true; },
  }), /synchronous import failure/u);
  assert.equal(smokeStarted, true);
});

test('serial consumer checks wait for imports before starting any smoke', async () => {
  const started = []; let finishImports;
  const importsDone = new Promise(accept => { finishImports = accept; });
  const work = runConsumerChecks({ serial: true,
    importCheck: async () => { started.push('imports'); await importsDone; return 'import result'; },
    smokeChecks: async () => { started.push('smokes'); },
  });
  try { await new Promise(accept => setImmediate(accept)); assert.deepEqual(started, ['imports']); }
  finally { finishImports(); await work; }
  assert.equal(await work, 'import result'); assert.deepEqual(started, ['imports', 'smokes']);
});

test('serial consumer import failures preserve their exact cause and never start smokes', async () => {
  for (const failure of [new Error('failed import'), undefined, 0]) {
    let smokeStarted = false;
    await assert.rejects(runConsumerChecks({ serial: true,
      importCheck: async () => { throw failure; }, smokeChecks: async () => { smokeStarted = true; },
    }), error => error === failure);
    assert.equal(smokeStarted, false);
  }
});

test('four-slot consumers queue the prioritized smoke before ordinary smokes', async (context) => {
  await mkdir(resolve('tmp', 'tests'), { recursive: true });
  const root = await mkdtemp(resolve('tmp', 'tests', 'smoke-priority-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, '.npmrc'), '');
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  const packages = [];
  for (const name of ['one', 'two', 'three', 'four', 'priority']) {
    const packageRoot = join(root, name), directory = join(packageRoot, 'package-consumer');
    const consumerScript = join(directory, 'verify.mjs');
    await mkdir(directory, { recursive: true });
    await writeFile(consumerScript, name);
    packages.push({ name: `@example/${name}`, version: '1.0.0', packageRoot, bins: [], exports: [],
      workspaceDependencies: [], verification: { consumerScript, ...(name === 'priority' ? { consumerSmokePriority: 1 } : {}) } });
  }
  const queued = [];
  const testRun = {
    budget: { limit: 4 },
    run: async ({ name, cwd, workers }) => {
      assert.equal(workers, 1);
      if (name !== 'consumer imports') {
        queued.push(name);
        const label = name.split('/').at(-1);
        assert.equal(await readFile(join(cwd, 'verify.mjs'), 'utf8'), label);
      }
      return { stdout: '' };
    },
  };
  await packageRunner.runCleanPackageConsumer({ consumerRoot: join(root, 'consumer'),
    model: { repositoryRoot: root, packages }, testRun,
    references: new Map(packages.map(({ name }) => [name, '1.0.0'])),
    install: async () => {},
  });
  assert.equal(queued[0], 'consumer smoke @example/priority');
  assert.deepEqual(queued.toSorted(), packages.map(({ name }) => `consumer smoke ${name}`).sort());
});

test('Windows CI consumer partitions keep all public imports and install the remaining smoke closure', async (context) => {
  await mkdir(resolve('tmp', 'tests'), { recursive: true });
  const root = await mkdtemp(resolve('tmp', 'tests', 'smoke-partition-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, '.npmrc'), '');
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  const packages = [];
  for (const name of ['ordinary', 'priority']) {
    const packageRoot = join(root, name), folder = join(packageRoot, 'package-consumer');
    await mkdir(folder, { recursive: true });
    const consumerScript = join(folder, 'verify.mjs');
    await writeFile(consumerScript, name);
    packages.push({ name: `@example/${name}`, version: '1.0.0', packageRoot, bins: [], exports: [{ specifier: `@example/${name}` }],
      workspaceDependencies: [], verification: { consumerScript, ...(name === 'priority'
        ? { consumerSmokePriority: 1 }
        : { consumerDependencies: ['@example/support'] }) } });
  }
  packages.push({ name: '@example/runtime', bins: [], exports: [{ specifier: '@example/runtime' }], workspaceDependencies: [], verification: {} },
    { name: '@example/support', bins: [], exports: [{ specifier: '@example/support/node' }], workspaceDependencies: ['@example/runtime'], verification: {} });
  const names = packages.map(({ name }) => name);
  const runPartition = async consumerSmokePartition => {
    const executed = [], installs = [], imports = [];
    await packageRunner.runCleanPackageConsumer({
      consumerRoot: join(root, consumerSmokePartition), consumerSmokePartition, model: { repositoryRoot: root, packages },
      references: new Map(names.map(name => [name, '1.0.0'])),
      install: async ({ cwd }) => installs.push(Object.keys(JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')).dependencies)),
      testRun: { budget: { limit: 1 }, run: async ({ cwd, name, workers }) => {
        assert.equal(workers, 1);
        executed.push(name);
        if (name === 'consumer imports') {
          const script = await readFile(join(cwd, 'verify.mjs'), 'utf8');
          imports.push(...Array.from(script.matchAll(/await import\("([^"]+)"\);/gu), match => match[1]));
        }
        return { stdout: '' };
      } },
    });
    return { executed, installs, imports };
  };
  assert.deepEqual(await runPartition('prioritized'), {
    executed: ['consumer imports', 'consumer smoke @example/priority'],
    installs: [['@example/ordinary', '@example/priority', '@example/runtime', '@example/support']],
    imports: ['@example/ordinary', '@example/priority', '@example/runtime', '@example/support/node'],
  });
  assert.deepEqual(await runPartition('remaining'), {
    executed: ['consumer smoke @example/ordinary'],
    installs: [['@example/ordinary', '@example/runtime', '@example/support']],
    imports: [],
  });
});

test('consumer smoke directories leave bounded path space and remain distinct for long package names', async (context) => {
  await mkdir(resolve('tmp', 'tests'), { recursive: true });
  const root = await mkdtemp(resolve('tmp', 'tests', 'smoke-path-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, '.npmrc'), '');
  await writeFile(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  const packages = [];
  const receiptPaths = [];
  for (let index = 0; index < 2; index += 1) {
    const packageRoot = join(root, `source-${index}`);
    const consumerScript = join(packageRoot, 'package-consumer', 'verify.mjs');
    await mkdir(join(packageRoot, 'package-consumer'), { recursive: true });
    await writeFile(join(packageRoot, 'toolchain.txt'), `tooling-${index}`);
    const receiptPath = join(root, `receipt-${index}.json`);
    receiptPaths.push(receiptPath);
    await writeFile(consumerScript, [
      "import assert from 'node:assert/strict';",
      "import { readFile, writeFile } from 'node:fs/promises';",
      "import { join, relative } from 'node:path';",
      `assert.equal(await readFile(join(process.env.PACKAGE_CONSUMER_TOOLING_ROOT, 'toolchain.txt'), 'utf8'), 'tooling-${index}');`,
      'const path = relative(process.env.PACKAGE_CONSUMER_ROOT, process.cwd());',
      // 为 smoke 自行创建的 Git checkout 留出空间，不随 npm 包名增加路径深度。
      "assert.ok(path.length <= 32, 'consumer smoke directory exhausted the path budget: ' + path);",
      `await writeFile(${JSON.stringify(receiptPath)}, JSON.stringify({ path }));`,
      '',
    ].join('\n'));
    packages.push({ name: `@example/${'long-package-name-'.repeat(8)}${index}`, version: '1.0.0',
      packageRoot, bins: [], exports: [], workspaceDependencies: [], verification: { consumerScript } });
  }
  await packageRunner.runCleanPackageConsumer({ consumerRoot: join(root, 'consumer'),
    model: { repositoryRoot: root, packages },
    references: new Map(packages.map(({ name }) => [name, '1.0.0'])),
    install: async () => {},
  });
  const receipts = await Promise.all(receiptPaths.map(async (path) => JSON.parse(await readFile(path, 'utf8'))));
  assert.notEqual(receipts[0].path, receipts[1].path);
});
