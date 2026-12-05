import { cp, lstat, mkdir, readdir, realpath, rename } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { collectDistDigests } from './check-fingerprint.mjs';
import { coverageShardDirectoryName } from './ci-coverage-shards.mjs';
import { ensureTestTemporaryDirectory } from './test-temporary-directory.mjs';

const invalidBuild = () => new Error('CI_BUILD_ARTIFACT_INVALID');
const attemptNumber = value => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) throw invalidBuild();
  return Number(value);
};

const assertDirectory = async path => {
  const entry = await lstat(path);
  if (entry.isSymbolicLink() || !entry.isDirectory() || await realpath(path) !== path) throw invalidBuild();
};

async function assertPlainBuild(directory) {
  await assertDirectory(directory);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) await assertPlainBuild(resolve(directory, entry.name));
    else if (!entry.isFile()) throw invalidBuild();
  }
}

export async function stageCoverageBuild({ shardDirectory, packages, signal }) {
  const directory = resolve(shardDirectory, 'build');
  await mkdir(directory);
  for (const { packageRoot } of packages) {
    signal?.throwIfAborted();
    await cp(resolve(packageRoot, 'dist'), resolve(directory, basename(packageRoot), 'dist'), {
      recursive: true, force: false, errorOnExist: true,
    });
  }
}

/** 复用第一片的构建。全部分片收据先核对摘要，再允许汇总加载产物。 */
export async function restoreCoverageBuild({ repositoryRoot, directory, packages, attempt, verify, signal }) {
  signal?.throwIfAborted();
  const current = attemptNumber(attempt);
  await lstat(directory);
  const root = await ensureTestTemporaryDirectory(repositoryRoot, directory);
  const attempts = (await readdir(root)).flatMap(name => {
    const match = /^part-1-attempt-([1-9]\d*)$/u.exec(name);
    return match ? [attemptNumber(match[1])] : [];
  });
  const newest = Math.max(...attempts);
  if (attempts.length === 0 || newest > current) throw invalidBuild();
  const firstShard = resolve(root, coverageShardDirectoryName(1, String(newest)));
  await assertDirectory(firstShard);
  const snapshot = resolve(firstShard, 'build');
  await assertDirectory(snapshot);
  const packageNames = packages.map(({ packageRoot }) => basename(packageRoot)).sort();
  if (!isDeepStrictEqual((await readdir(snapshot)).sort(), packageNames)) throw invalidBuild();
  const inputs = await Promise.all(packages.map(async item => {
    if (dirname(item.packageRoot) !== resolve(repositoryRoot, 'packages')) throw invalidBuild();
    await assertDirectory(item.packageRoot);
    const packageRoot = resolve(snapshot, basename(item.packageRoot));
    await assertDirectory(packageRoot);
    if (!isDeepStrictEqual(await readdir(packageRoot), ['dist'])) throw invalidBuild();
    await assertPlainBuild(resolve(packageRoot, 'dist'));
    const target = resolve(item.packageRoot, 'dist');
    try { await lstat(target); throw invalidBuild(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { ...item, packageRoot };
  }));
  const digests = await collectDistDigests(inputs);
  const evidence = await verify(digests);
  signal?.throwIfAborted();
  for (const [index, item] of inputs.entries()) {
    await rename(resolve(item.packageRoot, 'dist'), resolve(packages[index].packageRoot, 'dist'));
  }
  if (!isDeepStrictEqual(await collectDistDigests(packages), digests)) throw invalidBuild();
  signal?.throwIfAborted();
  return evidence;
}
