import { cp, lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { collectDistDigests } from '../check/check-fingerprint.mjs';
import { assertCoverageBinding } from './ci-coverage-shards.mjs';
import { ensureTestTemporaryDirectory } from '../shared/test-temporary-directory.mjs';

const invalidBuild = () => new Error('CI_BUILD_ARTIFACT_INVALID');
const attemptNumber = value => {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) throw invalidBuild();
  return Number(value);
};

const assertDirectory = async path => {
  const entry = await lstat(path);
  if (entry.isSymbolicLink() || !entry.isDirectory() || await realpath(path) !== path) throw invalidBuild();
};

async function assertPlainBuild(directory, portable) {
  await assertDirectory(directory);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) await assertPlainBuild(resolve(directory, entry.name), portable);
    else if (!entry.isFile() || portable && !/(?:\.js|\.d\.ts)(?:\.map)?$/u.test(entry.name)) throw invalidBuild();
  }
}

async function stageCoverageBuild({ directory, packages, signal }) {
  await mkdir(directory);
  for (const { packageRoot } of packages) {
    signal?.throwIfAborted();
    await cp(resolve(packageRoot, 'dist'), resolve(directory, basename(packageRoot), 'dist'), {
      recursive: true, force: false, errorOnExist: true,
    });
  }
}

export async function stagePreparedCoverageBuild({ repositoryRoot, directory, packages, binding, signal }) {
  signal?.throwIfAborted();
  const name = `build-attempt-${attemptNumber(binding.attempt)}`;
  assertCoverageBinding(binding, binding);
  const root = await ensureTestTemporaryDirectory(repositoryRoot, directory), prepared = resolve(root, name);
  await mkdir(prepared);
  await stageCoverageBuild({ directory: resolve(prepared, 'build'), packages, signal });
  signal?.throwIfAborted();
  const manifest = { kind: 'ci-coverage-build', schemaVersion: 1, binding };
  await writeFile(resolve(prepared, 'manifest.json'), `${JSON.stringify(manifest)}\n`, { flag: 'wx' });
}

async function readPreparedCoverageBuild({ repositoryRoot, directory, attempt, linuxBuildAttempt, signal }) {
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
  if (linuxBuildAttempt !== undefined && newest !== attemptNumber(linuxBuildAttempt)) throw invalidBuild();
  const prepared = resolve(root, `build-attempt-${newest}`);
  await assertDirectory(prepared);
  if (!isDeepStrictEqual((await readdir(prepared)).sort(), ['build', 'manifest.json'])) throw invalidBuild();
  const manifestPath = resolve(prepared, 'manifest.json');
  const info = await lstat(manifestPath);
  if (!info.isFile() || info.size > 16_384) throw invalidBuild();
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest?.kind !== 'ci-coverage-build' || manifest.schemaVersion !== 1
    || manifest.binding?.attempt !== String(newest)) throw invalidBuild();
  return { prepared, binding: manifest.binding };
}

function assertPortableLinuxBinding(observed, expected) {
  if (observed.platform !== 'linux' || expected.platform !== 'win32' || expected.architecture !== 'x64') throw invalidBuild();
  // 只跨过构建作业的宿主及目录。源码、编译结果、Node、架构及运行身份继续严格一致。
  assertCoverageBinding(observed, { ...expected, platform: observed.platform,
    workers: observed.workers, repositoryRoot: observed.repositoryRoot });
}

export async function comparePreparedLinuxBuild({ binding: current, ...options }) {
  if (options.linuxBuildAttempt === undefined) throw invalidBuild();
  const { binding } = await readPreparedCoverageBuild(options);
  assertPortableLinuxBinding(binding, current);
}

export async function restorePreparedCoverageBuild({ packages, bind, portable = false, ...options }) {
  const { repositoryRoot, linuxBuildAttempt, signal } = options;
  if (portable && linuxBuildAttempt === undefined) throw invalidBuild();
  const { prepared, binding } = await readPreparedCoverageBuild(options);
  return restoreBuildSnapshot({ repositoryRoot, snapshot: resolve(prepared, 'build'), packages, signal, portable,
    verify: async digests => {
      const expected = await bind(digests);
      if (portable) assertPortableLinuxBinding(binding, expected);
      else assertCoverageBinding(binding, expected);
    } });
}

async function restoreBuildSnapshot({ repositoryRoot, snapshot, packages, verify, signal, portable }) {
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
    await assertPlainBuild(resolve(packageRoot, 'dist'), portable);
    const target = resolve(item.packageRoot, 'dist');
    try { await lstat(target); throw invalidBuild(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { ...item, packageRoot };
  }));
  const digests = await collectDistDigests(inputs);
  await verify(digests);
  signal?.throwIfAborted();
  for (const [index, item] of inputs.entries()) {
    await rename(resolve(item.packageRoot, 'dist'), resolve(packages[index].packageRoot, 'dist'));
  }
  if (!isDeepStrictEqual(await collectDistDigests(packages), digests)) throw invalidBuild();
  signal?.throwIfAborted();
}
