import { isAbsolute, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultExclude, defaultInclude } from 'vitest/config';
import { createHiddenVitestPool } from './hidden-vitest-pool.mjs';
import { coverageWorkerLimit } from '../testing/test-worker-budget.mjs';
import { createVitestBudgetConfig } from './vitest-budget-config.mjs';
import { discoverWorkspacePackageModel } from '../packages/workspace-packages.mjs';
import { loadPackageVerification } from '../packages/package-verification.mjs';

const unsupported = () => new Error('WORKSPACE_UNIFIED_CONFIG_UNSUPPORTED');
const inside = (root, path) => { const child = relative(root, path); return child && !child.startsWith('..') && !isAbsolute(child); };
const allowedTest = new Set(['pool', 'maxWorkers', 'fileParallelism', 'bail', 'setupFiles', 'reporters', 'outputFile', 'coverage', 'testTimeout', 'hookTimeout', 'environment']);

// Vitest 会把测试 include 追加到覆盖率 exclude。按同级目录合并，避免每个源码文件重复编译包数平方个模式。
function packagePatterns(prefixes) {
  const groups = Map.groupBy(prefixes, path => posix.dirname(path));
  return [...groups].flatMap(([parent, paths]) => {
    const names = paths.map(path => posix.basename(path));
    if (names.length < 2 || names.some(name => !/^[\w.-]+$/u.test(name))) return paths;
    return [posix.join(parent, '{' + names.join(',') + '}')];
  });
}

function reportWindowsCoverageError(error) {
  const { type, code, VITEST_TEST_PATH: file, VITEST_TEST_NAME: test, stack } = error;
  const frames = typeof stack === 'string'
    ? stack.split('\n').filter(line => /^\s+at /u.test(line)).slice(0, 8).map(line => line.trim().slice(0, 400)) : [];
  // Vitest 仍按原规则判失败；只记录用例与有界栈，不回显异常附带的输入。
  process.stderr.write(`WINDOWS_COVERAGE_UNHANDLED ${JSON.stringify({ type, code: typeof code === 'string' ? code : undefined, file, test, frames })}\n`);
}

/** 单项目复用转换图；只接受能逐项保持语义的包配置，不作隐式回退。 */
export async function createUnifiedVitestBudgetConfig({ packages, repositoryRoot, jobRoot, workers,
  configEnv, env = process.env, platform = process.platform, load = createVitestBudgetConfig }) {
  coverageWorkerLimit(workers);
  if (!packages.length || !jobRoot || packages.some(value => !inside(repositoryRoot, value.packageRoot))) throw unsupported();
  for (const [index, value] of packages.entries()) for (const other of packages.slice(index + 1)) {
    if (!relative(value.packageRoot, other.packageRoot) || inside(value.packageRoot, other.packageRoot) || inside(other.packageRoot, value.packageRoot)) throw unsupported();
  }
  if (env.VITEST_MAX_WORKERS !== undefined && (!Reflect.deleteProperty(env, 'VITEST_MAX_WORKERS') || env.VITEST_MAX_WORKERS !== undefined)) throw unsupported();
  const shardMode = env.FORGE_CHECK_COVERAGE_SHARD === '1';
  const fullOrder = env.FORGE_CHECK_COVERAGE_FULL_ORDER === '1';
  const fastLocal = !shardMode && fullOrder && workers >= 6 && env.FORGE_CHECK_WORKER_CEILING === String(workers + 2);
  const settings = [], prefixes = [], serialFiles = [];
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
    prefixes.push(prefix);
    const fastSerial = fastLocal ? value.verification?.windowsFastSerialCoverageTests : undefined;
    serialFiles.push(...(fastSerial ?? value.verification?.windowsSerialCoverageTests ?? []).map(path => `${prefix}/${path}`));
  }
  const patterns = packagePatterns(prefixes);
  const include = patterns.flatMap(prefix => defaultInclude.map(pattern => prefix + '/' + pattern));
  const coverageInclude = patterns.map(prefix => prefix + '/src/**/*.ts');
  const sequencer = shardMode || fullOrder ? (await import('./vitest-shard-sequencer.mjs')).default : undefined;
  const linuxCiShard = shardMode && platform === 'linux' && env.FORGE_CI_LINUX_SHARDS !== undefined;
  const windowsShard = shardMode && platform === 'win32';
  const extraWork = windowsShard && env.FORGE_CHECK_COVERAGE_EXTRA_WORK !== undefined
    ? JSON.parse(env.FORGE_CHECK_COVERAGE_EXTRA_WORK) : undefined;
  const weights = Object.fromEntries(packages.flatMap(({ packageRoot, verification }) => Object.entries({
    ...verification?.coverageShardWeights,
    ...(linuxCiShard ? verification?.linuxCiCoverageShardWeights : undefined),
    ...(windowsShard ? verification?.windowsCoverageShardWeights : undefined),
  }).map(([path, weight]) => [resolve(packageRoot, path), weight])));
  // 合并按 blob 的项目名归集，因此单 worker 的 CI 汇总也加载相同的项目布局。
  const serialProject = platform === 'win32' && (workers > 1 || shardMode) && serialFiles.length ? 'windows-serial' : undefined;
  const provide = { forgePackageSettings: settings, ...(shardMode || fullOrder ? { forgeCoverageShardWeights: weights } : {}),
    ...(windowsShard && workers > 1 ? { forgeCoverageShardOrder: true,
      forgeCoverageExclusiveProject: serialProject, forgeCoverageSerialWeightFactor: Math.min(workers, 3) } : {}),
    ...(extraWork ? { forgeCoverageShardExtraWork: extraWork } : {}),
    ...(fullOrder ? { forgeCoverageFullOrder: true } : {}) };
  const shared = { pool: createHiddenVitestPool({ workers, exclusiveProject: serialProject }), isolate: true, bail: 1, provide,
    setupFiles: [fileURLToPath(new URL('./vitest-package-setup.mjs', import.meta.url))] };
  const parallel = { ...shared, include, maxWorkers: workers, fileParallelism: workers > 1 };
  // 同一个覆盖率进程先排空普通文件，再用一个 worker 运行依赖原生 Windows 进程的场景。
  const projects = serialProject
    ? [{ root: repositoryRoot, cacheDir: resolve(jobRoot, 'cache', 'parallel'), test: { ...parallel, name: 'workspace',
        exclude: [...defaultExclude, ...serialFiles], sequence: { groupOrder: 0 } } },
      { root: repositoryRoot, cacheDir: resolve(jobRoot, 'cache', serialProject), test: { ...shared, name: serialProject,
        include: serialFiles, maxWorkers: 1, fileParallelism: false, sequence: { groupOrder: 1 } } }]
    : undefined;
  return { root: repositoryRoot, cacheDir: resolve(jobRoot, 'cache'), test: {
    ...parallel, ...(projects ? { projects } : {}),
    ...(sequencer ? { sequence: { sequencer } } : {}),
    ...(windowsShard ? { onUnhandledError: reportWindowsCoverageError } : {}),
    reporters: ['default', 'json'], outputFile: { json: resolve(jobRoot, 'results.json') },
    coverage: { provider: 'v8', reporter: ['json'], reportsDirectory: resolve(jobRoot, 'coverage'), include: coverageInclude },
  } };
}

export default async configEnv => {
  const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
  const roots = JSON.parse(process.env.FORGE_CHECK_PACKAGE_ROOTS ?? 'null');
  const model = await discoverWorkspacePackageModel({ repositoryRoot });
  if (!Array.isArray(roots) || !roots.length || new Set(roots).size !== roots.length
    || roots.some(root => !model.packages.some(value => value.packageRoot === root))) throw unsupported();
  const packages = roots.map(root => model.packages.find(value => value.packageRoot === root));
  for (const value of packages) value.verification = await loadPackageVerification(value);
  return createUnifiedVitestBudgetConfig({ packages, repositoryRoot, jobRoot: process.env.FORGE_CHECK_JOB_ROOT,
    workers: coverageWorkerLimit(), configEnv });
};
