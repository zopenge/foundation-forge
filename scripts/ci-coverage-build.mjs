import { cp, lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { collectDistDigests } from './check-fingerprint.mjs';
import { assertCoverageBinding, coverageShardDirectoryName } from './ci-coverage-shards.mjs';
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
  return restoreBuildSnapshot({ repositoryRoot, snapshot: resolve(firstShard, 'build'), packages, verify, signal });
}

export async function stagePreparedCoverageBuild({ repositoryRoot, directory, packages, binding, signal }) {
  signal?.throwIfAborted();
  const name = `build-attempt-${attemptNumber(binding.attempt)}`;
  assertCoverageBinding(binding, binding);
  const root = await ensureTestTemporaryDirectory(repositoryRoot, directory), prepared = resolve(root, name);
  await mkdir(prepared);
  await stageCoverageBuild({ shardDirectory: prepared, packages, signal });
  signal?.throwIfAborted();
  const manifest = { kind: 'ci-coverage-build', schemaVersion: 1, binding };
  await writeFile(resolve(prepared, 'manifest.json'), `${JSON.stringify(manifest)}\n`, { flag: 'wx' });
}

export async function restorePreparedCoverageBuild({ repositoryRoot, directory, packages, attempt, bind, signal }) {
  signal?.throwIfAborted();
  const current = attemptNumber(attempt);
  await lstat(directory);
  const root = await ensureTestTemporaryDirectory(repositoryRoot, directory);
  const attempts = (await readdir(root)).map(name => {
    const matched = /^build-attempt-([1-9]\d*)$/u.exec(name);
    if (!matched) throw invalidBuild();
    return attemptNumber(matched[1]);
  });
  const newest = Math.max(...attempts);
  if (!attempts.length || newest > current) throw invalidBuild();
  const prepared = resolve(root, `build-attempt-${newest}`);
  await assertDirectory(prepared);
  if (!isDeepStrictEqual((await readdir(prepared)).sort(), ['build', 'manifest.json'])) throw invalidBuild();
  const manifestPath = resolve(prepared, 'manifest.json');
  const info = await lstat(manifestPath);
  if (!info.isFile() || info.size > 16_384) throw invalidBuild();
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest?.kind !== 'ci-coverage-build' || manifest.schemaVersion !== 1
    || manifest.binding?.attempt !== String(newest)) throw invalidBuild();
  return restoreBuildSnapshot({ repositoryRoot, snapshot: resolve(prepared, 'build'), packages, signal,
    verify: async digests => assertCoverageBinding(manifest.binding, await bind(digests)) });
}

async function restoreBuildSnapshot({ repositoryRoot, snapshot, packages, verify, signal }) {
  signal?.throwIfAborted();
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
