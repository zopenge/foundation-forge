import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultExclude, defaultInclude } from 'vitest/config';
import { createHiddenVitestPool } from './hidden-vitest-pool.mjs';
import { testWorkerLimit } from './test-worker-budget.mjs';
import { createVitestBudgetConfig } from './vitest-budget-config.mjs';
import { discoverWorkspacePackageModel } from './workspace-packages.mjs';
import { loadPackageVerification } from './package-verification.mjs';

const unsupported = () => new Error('WORKSPACE_UNIFIED_CONFIG_UNSUPPORTED');
const inside = (root, path) => { const child = relative(root, path); return child && !child.startsWith('..') && !isAbsolute(child); };
const allowedTest = new Set(['pool', 'maxWorkers', 'fileParallelism', 'bail', 'setupFiles', 'reporters', 'outputFile', 'coverage', 'testTimeout', 'hookTimeout', 'environment']);

/** 单项目复用转换图；只接受能逐项保持语义的包配置，不作隐式回退。 */
export async function createUnifiedVitestBudgetConfig({ packages, repositoryRoot, jobRoot, workers,
  configEnv, env = process.env, platform = process.platform, load = createVitestBudgetConfig }) {
  testWorkerLimit(workers);
  if (!packages.length || !jobRoot || packages.some(value => !inside(repositoryRoot, value.packageRoot))) throw unsupported();
  for (const [index, value] of packages.entries()) for (const other of packages.slice(index + 1)) {
    if (!relative(value.packageRoot, other.packageRoot) || inside(value.packageRoot, other.packageRoot) || inside(other.packageRoot, value.packageRoot)) throw unsupported();
  }
  if (env.VITEST_MAX_WORKERS !== undefined && (!Reflect.deleteProperty(env, 'VITEST_MAX_WORKERS') || env.VITEST_MAX_WORKERS !== undefined)) throw unsupported();
  const shardMode = env.FORGE_CHECK_COVERAGE_SHARD === '1';
  const fullOrder = env.FORGE_CHECK_COVERAGE_FULL_ORDER === '1';
  const serialPlatform = platform === 'win32' && (workers > 1 || shardMode) ? 'windows'
    : platform === 'linux' && fullOrder && workers === 4 ? 'linux' : undefined;
  const settings = [], include = [], coverageInclude = [], serialFiles = [];
  for (const [index, value] of packages.entries()) {
    if (Math.min(workers, value.verification?.coverageWorkers ?? workers) !== workers) throw unsupported();
    const base = await load({ packageRoot: value.packageRoot, jobRoot: resolve(jobRoot, 'packages', String(index)), workers, configEnv });
    const test = base.test ?? {}, coverage = test.coverage ?? {};
    if (Object.keys(base).some(key => !['root', 'cacheDir', 'test'].includes(key)) || relative(value.packageRoot, base.root ?? value.packageRoot)
      || Object.keys(test).some(key => !allowedTest.has(key)) || (test.setupFiles?.length ?? 0) !== 0
      || (test.environment ?? 'node') !== 'node' || coverage.provider !== 'v8'
      || Object.keys(coverage).some(key => !['provider', 'reporter', 'reportsDirectory'].includes(key))) throw unsupported();
    const row = { packageRoot: value.packageRoot };
    for (const key of ['testTimeout', 'hookTimeout']) if (test[key] !== undefined) {
      if (!Number.isFinite(test[key]) || test[key] < 0) throw unsupported();
      row[key] = test[key];
    }
    settings.push(row);
    const prefix = relative(repositoryRoot, value.packageRoot).replaceAll('\\', '/');
    include.push(...defaultInclude.map(pattern => `${prefix}/${pattern}`));
    coverageInclude.push(`${prefix}/src/**/*.ts`);
    if (serialPlatform) serialFiles.push(...(value.verification?.[`${serialPlatform}SerialCoverageTests`] ?? []).map(path => `${prefix}/${path}`));
  }
  const sequencer = shardMode || fullOrder ? (await import('./vitest-shard-sequencer.mjs')).default : undefined;
  const weights = Object.fromEntries(packages.flatMap(value => Object.entries(value.verification?.coverageShardWeights ?? {})
    .map(([path, weight]) => [resolve(value.packageRoot, path), weight])));
  // 合并按 blob 的项目名归集，因此单 worker 的 CI 汇总也加载相同的项目布局。
  const serialProject = serialFiles.length ? `${serialPlatform}-serial` : undefined;
  const concurrentShard = shardMode && platform === 'win32' && env.FORGE_CHECK_COVERAGE_CONCURRENT_SHARD !== undefined
    ? Number(env.FORGE_CHECK_COVERAGE_CONCURRENT_SHARD) : undefined;
  const provide = { forgePackageSettings: settings, ...(shardMode || fullOrder ? { forgeCoverageShardWeights: weights } : {}),
    ...(shardMode && platform === 'win32' && workers > 1 ? { forgeCoverageShardOrder: true,
      forgeCoverageExclusiveProject: serialProject,
      forgeCoverageShardWorkers: testWorkerLimit(env.FORGE_CHECK_COVERAGE_PARTITION_WORKERS ?? workers),
      ...(concurrentShard === undefined ? {} : { forgeCoverageConcurrentShard: concurrentShard }) } : {}),
    ...(fullOrder ? { forgeCoverageFullOrder: true } : {}) };
  const shared = { pool: createHiddenVitestPool({ workers, exclusiveProject: serialProject }), isolate: true, bail: 1, provide,
    setupFiles: [fileURLToPath(new URL('./vitest-package-setup.mjs', import.meta.url))] };
  const parallel = { ...shared, include, maxWorkers: workers, fileParallelism: workers > 1 };
  // 独占项目在普通 worker 的进程关闭后单路运行。
  const projects = serialProject
    ? [{ root: repositoryRoot, cacheDir: resolve(jobRoot, 'cache', 'parallel'), test: { ...parallel, name: 'workspace',
        exclude: [...defaultExclude, ...serialFiles], sequence: { groupOrder: 0 } } },
      { root: repositoryRoot, cacheDir: resolve(jobRoot, 'cache', serialProject), test: { ...shared, name: serialProject,
        include: serialFiles, maxWorkers: 1, fileParallelism: false, sequence: { groupOrder: 1 } } }]
    : undefined;
  return { root: repositoryRoot, cacheDir: resolve(jobRoot, 'cache'), test: {
    ...parallel, ...(projects ? { projects } : {}),
    ...(sequencer ? { sequence: { sequencer } } : {}),
    reporters: ['default', 'json'], outputFile: { json: resolve(jobRoot, 'results.json') },
    coverage: { provider: 'v8', reporter: ['json'], reportsDirectory: resolve(jobRoot, 'coverage'), include: coverageInclude },
  } };
}

export default async configEnv => {
  const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
  const roots = JSON.parse(process.env.FORGE_CHECK_PACKAGE_ROOTS ?? 'null');
  const model = await discoverWorkspacePackageModel({ repositoryRoot });
  if (!Array.isArray(roots) || !roots.length || new Set(roots).size !== roots.length
    || roots.some(root => !model.packages.some(value => value.packageRoot === root))) throw unsupported();
  const packages = roots.map(root => model.packages.find(value => value.packageRoot === root));
  for (const value of packages) value.verification = await loadPackageVerification(value);
  return createUnifiedVitestBudgetConfig({ packages, repositoryRoot, jobRoot: process.env.FORGE_CHECK_JOB_ROOT,
    workers: testWorkerLimit(), configEnv });
};
