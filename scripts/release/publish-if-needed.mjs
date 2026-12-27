import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, resolve } from 'node:path';

import {
  assertBootstrapReleasePlan,
  assertNextReleasePlan,
  assertTrustedPublishingReady,
  createNpmPublishArguments,
  createReleasePlan,
  executeReleasePlan,
} from './release-plan.mjs';
import { readBootstrapBundle, stageBootstrapFile } from './bootstrap-bundle.mjs';
import { readReleaseGitState } from './github-release.mjs';
import { createChangesetsOutputReporter } from './changesets-output.mjs';
import {
  createPackageManagerInvocation,
  findNpmCliPath,
} from '../shared/package-manager-command.mjs';
import { loadReleasePolicy } from './release-policy.mjs';
import { createNpmEnvironment } from './release-environment.mjs';
import { npmAuthenticationArguments } from './release-authentication.mjs';
import { discoverWorkspacePackageModel } from '../packages/workspace-packages.mjs';
import { assertFullCheckReceipt, fullCheckRequired } from '../check/check-release-gate.mjs';
import { verifyTarball } from '../packages/package-consumer-runner.mjs';

async function verifiedBytes(path, sha256) {
  if (!(await lstat(path)).isFile()) throw fullCheckRequired('TARBALL_NOT_FILE');
  const bytes = await readFile(path);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw fullCheckRequired('TARBALL_CHANGED');
  return bytes;
}

export async function assertStagedTarball({ path, sha256 }) {
  await verifiedBytes(path, sha256);
}

// 逐包复制已实际安装的原始字节。隔离发布使用的路径，禁止重新打包掩盖输入变化。
export async function stageVerifiedTarball(root, directory, pkg, entry) {
  const filename = entry?.filename;
  if (typeof filename !== 'string' || basename(filename) !== filename || !filename.endsWith('.tgz')
    || /[\\/:]/u.test(filename)) throw fullCheckRequired('TARBALL_PATH');
  const bytes = await verifiedBytes(resolve(root, 'tmp/check-cache/packs', filename), entry.sha256);
  const path = resolve(directory, filename);
  await writeFile(path, bytes, { flag: 'wx' });
  verifyTarball(pkg, path, root);
  return { path, sha256: entry.sha256 };
}

export const publishIfNeeded = async ({ tag, bootstrap = false, model, policy,
  environment = process.env, onPublishState, expectedNames, authMode = 'otp', bootstrapRun, expectedCommit,
} = {}) => {
  const authenticationArguments = npmAuthenticationArguments(authMode);
  if (authMode === 'web' && !bootstrap) throw new Error('WEB_AUTH_BOOTSTRAP_ONLY');
  const repositoryRoot = model?.repositoryRoot ?? fileURLToPath(new URL('../../', import.meta.url));
  if (bootstrapRun !== undefined && (!bootstrap || tag !== 'next' || !expectedNames?.length || !expectedCommit)) {
    throw new Error('BOOTSTRAP_BUNDLE_FORBIDDEN');
  }
  const bundle = bootstrapRun === undefined ? undefined
    : await readBootstrapBundle({ model, policy, runId: bootstrapRun, names: expectedNames });
  const receipt = bundle ? undefined : await assertFullCheckReceipt(repositoryRoot);

  async function publishedVersions(packageName, registry) {
    const response = await globalThis.fetch(`${registry}/${encodeURIComponent(packageName)}`, {
      headers: { accept: 'application/json' },
      signal: globalThis.AbortSignal.timeout(30_000),
    });
    if (response.status === 404) {
      return new Set();
    }
    if (!response.ok) {
      throw new Error(`npm registry returned ${response.status} for ${packageName}`);
    }
    const metadata = await response.json();
    if (metadata == null || typeof metadata !== 'object' || metadata.versions == null || typeof metadata.versions !== 'object') {
      throw new Error(`npm registry returned invalid version metadata for ${packageName}`);
    }
    return new Set(Object.keys(metadata.versions));
  }

  function run(command, args, { cwd = repositoryRoot, env = environment } = {}) {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(command, args, { cwd, env, stdio: 'inherit', shell: false, windowsHide: true });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code === 0) {
          resolvePromise();
        } else {
          reject(new Error(`${command} exited with code ${String(code ?? 1)}`));
        }
      });
    });
  }

  function capture(command, args) {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(command, args, {
        cwd: repositoryRoot,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.once('error', reject);
      child.once('exit', (code) => resolvePromise({ code: code ?? 1, stderr, stdout }));
    });
  }

  const changesetsOutputReporter = await createChangesetsOutputReporter(
    process.env.CHANGESETS_OUTPUT,
  );

  async function runPackageManager(manager, args) {
    const invocation = createPackageManagerInvocation(manager, args, {
      npmCliPath: process.platform === 'win32' && manager === 'npm'
        ? findNpmCliPath()
        : undefined,
    });
    await run(invocation.command, invocation.args, {
      env: manager === 'npm' ? createNpmEnvironment(environment) : environment,
    });
  }

  async function packPackage(release) {
    if (bundle) return stageBootstrapFile(bundle, packDirectory, release);
    await assertFullCheckReceipt(repositoryRoot, receipt);
    const pkg = workspace.packages.find(value => value.name === release.name && value.version === release.version);
    if (!pkg) throw fullCheckRequired('RELEASE_PACKAGE_CHANGED');
    return stageVerifiedTarball(repositoryRoot, packDirectory, pkg, receipt.tarballDigests[release.name]);
  }

  async function publishTarball(tarball, tag) {
    if (bundle) {
      if (readReleaseGitState(repositoryRoot, policy.branch).headSha !== expectedCommit) throw new Error('RELEASE_SOURCE_CHANGED');
    } else await assertFullCheckReceipt(repositoryRoot, receipt);
    await assertStagedTarball(tarball);
    const args = createNpmPublishArguments(tarball.path, {
      provenance: !bootstrap,
      tag,
    });
    await runPackageManager('npm', [...args, ...authenticationArguments]);
  }

  async function ensureTag(release) {
    const tagName = `${release.name}@${release.version}`;
    const existing = await capture('git', ['rev-list', '-n', '1', tagName]);
    const head = await capture('git', ['rev-parse', 'HEAD']);
    if (head.code !== 0) {
      throw new Error(head.stderr || 'Unable to resolve HEAD');
    }
    if (existing.code === 0) {
      if (existing.stdout.trim() !== head.stdout.trim()) {
        throw new Error(`Git tag ${tagName} points to a different commit`);
      }
      process.stdout.write(`Existing tag: ${tagName}\n`);
      await changesetsOutputReporter.recordGitTag(release);
      return;
    }
    await run('git', ['tag', tagName]);
    process.stdout.write(`New tag: ${tagName}\n`);
    await changesetsOutputReporter.recordGitTag(release);
  }

  async function verifyTag(release) {
    const tagName = `${release.name}@${release.version}`;
    const existing = await capture('git', ['rev-list', '-n', '1', tagName]);
    if (existing.code !== 0 || existing.stdout.trim() === '') {
      throw new Error(
        `Published version ${release.name}@${release.version} is missing Git tag ${tagName}`,
      );
    }
    process.stdout.write(`Existing tag: ${tagName}\n`);
  }

  if (bootstrap && tag !== 'next') {
    throw new Error('Bootstrap publishing requires --tag next');
  }

  const [resolvedPolicy, workspace] = await Promise.all([
    policy ?? loadReleasePolicy(repositoryRoot),
    model ?? discoverWorkspacePackageModel({ repositoryRoot }),
  ]);
  const packages = workspace.packages.map(({ name, version }) => ({ name, version }));
  const states = await Promise.all(packages.map(async (packageJson) => ({
    ...packageJson,
    versions: await publishedVersions(packageJson.name, resolvedPolicy.registry),
  })));
  const releasePlan = createReleasePlan(states);
  if (bootstrap) {
    assertBootstrapReleasePlan(releasePlan);
  } else {
    assertTrustedPublishingReady(states);
    if (tag === 'next') {
      assertNextReleasePlan(releasePlan);
    }
  }
  const unpublished = releasePlan.filter((release) => release.needsPublish);
  if (expectedNames && JSON.stringify(unpublished.map(({ name }) => name).sort()) !== JSON.stringify([...expectedNames].sort())) {
    throw new Error('BOOTSTRAP_TARGETS_CHANGED：预检后 registry 状态变化，尚未 publish');
  }

  if (unpublished.length === 0) {
    process.stdout.write('All local package versions are already published; ensuring Git tags.\n');
  } else {
    process.stdout.write(`Publishing ${unpublished.map(({ name, version }) => `${name}@${version}`).join(', ')}\n`);
  }

  const packDirectory = await mkdtemp(resolve(repositoryRoot, 'tmp/release-packs-'));
  try {
    await executeReleasePlan(releasePlan, {
      ensureTag,
      pack: packPackage,
      publish: publishTarball,
      tag,
      verifyTag,
      onPublishState,
    });
  } finally {
    await rm(packDirectory, { force: true, recursive: true });
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tagIndex = process.argv.indexOf('--tag');
  const tag = tagIndex === -1 ? undefined : process.argv[tagIndex + 1];
  if (tagIndex !== -1 && !tag) throw new Error('Missing value for --tag');
  await publishIfNeeded({ tag, bootstrap: process.argv.includes('--bootstrap') });
}
