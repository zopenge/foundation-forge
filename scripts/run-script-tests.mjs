import { readFile, readdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverWorkspacePackageModel } from './workspace-packages.mjs';
import { createTestRunContext } from './test-run-context.mjs';
import { parseCoverageShard } from './ci-coverage-shards.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const directory = resolve(repositoryRoot, 'scripts/tests');
const invalidScheduling = () => new Error('SCRIPT_TEST_SCHEDULING_INVALID');
const validWeight = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 86_400;
const readScheduling = async () => JSON.parse(await readFile(new URL('./script-tests.verify.json', import.meta.url), 'utf8'));

/** 权重只影响分组；每个文件仍在原监督Job中逐文件隔离执行。 */
export const groupScriptTestFiles = (files, scheduling, count, available = files) => {
  if (!Array.isArray(files) || !files.length || new Set(files).size !== files.length
    || !Array.isArray(available) || new Set(available).size !== available.length
    || files.some(file => typeof file !== 'string' || !available.includes(file))
    || !Number.isInteger(count) || count < 1 || count > 8 || count > files.length
    || !scheduling || typeof scheduling !== 'object' || Array.isArray(scheduling)
    || Object.keys(scheduling).some(key => !['defaultWeight', 'weights'].includes(key))
    || !validWeight(scheduling.defaultWeight) || !scheduling.weights || typeof scheduling.weights !== 'object' || Array.isArray(scheduling.weights)
    || Object.entries(scheduling.weights).some(([file, weight]) => !available.includes(file) || !validWeight(weight))) throw invalidScheduling();
  if (count === 1) return [[...files]];
  const groups = Array.from({ length: count }, () => ({ weight: 0, files: [] }));
  const ordered = files.map((file, index) => ({ file, index, weight: scheduling.weights[file] ?? scheduling.defaultWeight }))
    .sort((left, right) => right.weight - left.weight || left.index - right.index);
  for (const value of ordered) {
    const group = groups.reduce((least, next) => next.weight < least.weight ? next : least);
    group.weight += value.weight;
    group.files.push(value);
  }
  return groups.map(group => group.files.sort((left, right) => left.index - right.index).map(value => value.file));
};

export const discoverScriptTestFiles = async () => (await readdir(directory)).filter(name => name.endsWith('.test.mjs'))
  .sort().map(name => resolve(directory, name));

export async function selectScriptSuiteFiles(args) {
  if (!args.length) return undefined;
  if (args.length !== 2 || args[0] !== '--ci-shard') throw invalidScheduling();
  const { index, count } = parseCoverageShard(args[1]);
  const [files, scheduling] = await Promise.all([discoverScriptTestFiles(), readScheduling()]);
  const groups = groupScriptTestFiles(files.map(file => basename(file)), scheduling, count);
  return groups[index - 1].map(file => resolve(directory, file));
}

export const runScriptTestSuite = async (context, { files: selected, scheduling: suppliedScheduling, serial = false } = {}) => {
  const available = await discoverScriptTestFiles();
  const files = selected ? selected.map(path => resolve(repositoryRoot, path)) : available;
  if (!files.length || files.some(path => !available.includes(path)) || new Set(files).size !== files.length) throw new Error('QUICK_SCRIPT_SELECTION_INVALID');
  // 每组预约父测试CLI和一个既有嵌套worker；单槽模式沿用原有嵌套例外。
  const workers = Math.min(2, context.budget.limit);
  const scheduling = suppliedScheduling === undefined ? await readScheduling() : suppliedScheduling;
  const count = serial ? 1 : Math.min(files.length, Math.max(1, Math.floor(context.budget.limit / workers)));
  const groups = groupScriptTestFiles(files.map(file => basename(file)), scheduling, count, available.map(file => basename(file)))
    .map(group => group.map(file => resolve(directory, file)));
  const failures = []; let cancelling;
  const results = await Promise.allSettled(groups.map((group, index) => context.budget.run({ name: 'test:scripts', workers }, async lease => {
    // 组内继续逐文件隔离，预约持续到整个owned Job及输出关闭。
    return context.execute({ name: groups.length === 1 ? 'test:scripts' : `test:scripts ${index + 1}/${groups.length}`, nestedWorkerLimit: 1,
      command: process.execPath, cwd: repositoryRoot, env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      args: [fileURLToPath(new URL('./run-script-test-worker.mjs', import.meta.url)), ...group] }, lease);
  }).catch(error => {
    if (!failures.includes(error)) failures.push(error);
    // 首败立即撤销其他组；等全部活动Job收尾后才交付失败，不隐藏二次收尾错误。
    cancelling ??= Promise.resolve().then(() => context.cancel?.(failures[0])).catch(cleanup => {
      if (!failures.includes(cleanup)) failures.push(cleanup);
    });
    throw error;
  })));
  await cancelling;
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'script groups failed during execution or cleanup', { cause: failures[0] });
  return results.map(result => result.value);
};
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let context;
  try {
    const files = await selectScriptSuiteFiles(process.argv.slice(2));
    const model = await discoverWorkspacePackageModel({ repositoryRoot });
    context = await createTestRunContext({ packages: model.packages });
    await runScriptTestSuite(context, { files });
  } catch (error) { process.stderr.write(`${error.stack ?? error}\n`); process.exitCode = 1; }
  finally { try { await context?.finalize(); } catch (error) { process.stderr.write(`${error.stack ?? error}\n`); process.exitCode = 1; } }
}
