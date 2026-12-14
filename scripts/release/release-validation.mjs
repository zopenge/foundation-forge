import { isDeepStrictEqual } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDistDigests, collectTarballDigests, collectWorkspaceFingerprint } from '../check/check-fingerprint.mjs';
import { discoverWorkspacePackageModel } from '../packages/workspace-packages.mjs';
import { runCiCheck } from '../ci/check-ci.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pending = resolve(root, 'tmp/check-cache/release-gates.json');

// 同一次 Release、同一次尝试中的中间状态。没有合并覆盖率时不能写 full 收据。
export function releaseScope(env, platform) {
  const { GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha } = env;
  if (platform !== 'linux' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || env.GITHUB_WORKFLOW !== 'Release' || env.GITHUB_JOB !== 'release' || env.FORGE_CHECK_TEST_WORKERS !== '4'
    || env.FORGE_RELEASE_SHARDS !== '2' || !/^[1-9]\d*$/u.test(run ?? '') || !/^[1-9]\d*$/u.test(attempt ?? '')
    || !/^[0-9a-f]{40}$/u.test(sha ?? '')) throw new Error('RELEASE_CHECK_SCOPE');
  return { run, attempt, sha };
}

async function evidence(scope, packages) {
  return { scope, fingerprint: await collectWorkspaceFingerprint(root), dist: await collectDistDigests(packages),
    tarballs: await collectTarballDigests(packages, resolve(root, 'tmp/check-cache/packs')) };
}

export function checkReleaseEvidence(previous, current) {
  if (!isDeepStrictEqual(previous, current)) throw new Error('RELEASE_CHECK_INPUT_CHANGED');
}

export async function runReleaseCheck({ signal, runFullCheck, prepare }) {
  const scope = releaseScope(process.env, process.platform);
  const { packages } = await discoverWorkspacePackageModel({ repositoryRoot: root });
  if (prepare) {
    const before = await collectWorkspaceFingerprint(root);
    await runFullCheck({ coverage: false, label: 'release gates', signal });
    const gates = await evidence(scope, packages);
    checkReleaseEvidence(before, gates.fingerprint);
    signal.throwIfAborted();
    await writeFile(pending, JSON.stringify(gates), { flag: 'wx' });
    return;
  }
  const gates = JSON.parse(await readFile(pending, 'utf8'));
  checkReleaseEvidence(gates, await evidence(scope, packages));
  await runCiCheck(['--merge', 'tmp/release-coverage'], signal);
  checkReleaseEvidence(gates, await evidence(scope, packages));
  signal.throwIfAborted();
  process.stdout.write('Release common gates and both current coverage shards verified.\n');
}
