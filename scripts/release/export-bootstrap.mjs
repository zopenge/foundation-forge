import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertFullCheckReceipt } from '../check/check-release-gate.mjs';
import { discoverWorkspacePackageModel } from '../packages/workspace-packages.mjs';
import { bootstrapFilename } from './bootstrap-bundle.mjs';
import { readReleaseGitState } from './github-release.mjs';
import { stageVerifiedTarball } from './publish-if-needed.mjs';
import { loadReleasePolicy } from './release-policy.mjs';
import { readPackageRegistryMetadata, selectBootstrapCandidates } from './release-registry.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const policy = await loadReleasePolicy(repositoryRoot);
const { headSha: commit } = readReleaseGitState(repositoryRoot, policy.branch);
const { GITHUB_SHA, GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt,
  REQUESTED_PACKAGES } = process.env;
if (GITHUB_SHA !== commit || repository !== policy.githubRepository) throw new Error('BOOTSTRAP_SOURCE_MISMATCH');
const filename = bootstrapFilename(runId, attempt);
const receipt = await assertFullCheckReceipt(repositoryRoot);
const model = await discoverWorkspacePackageModel({ repositoryRoot });
const names = REQUESTED_PACKAGES.trim().split(/\s+/u);
const targets = model.packages.filter(pkg => names.includes(pkg.name));
if (!targets.length || names.length !== targets.length) throw new Error('BOOTSTRAP_TARGETS_CHANGED');
const packages = [];
const tmp = resolve(repositoryRoot, 'tmp');
await mkdir(tmp, { recursive: true });
const directory = await mkdtemp(resolve(tmp, 'bootstrap-export-'));
try {
  for (const pkg of targets) {
    const { name, version } = pkg;
    const metadata = await readPackageRegistryMetadata({ name, registry: policy.registry });
    if (version !== '0.1.0-rc.0' || !selectBootstrapCandidates([{ name, version, metadata }]).length) {
      throw new Error('BOOTSTRAP_TARGET_NOT_NEW: ' + name);
    }
    const staged = await stageVerifiedTarball(repositoryRoot, directory, pkg, receipt.tarballDigests[name]);
    const bytes = await readFile(staged.path);
    if (createHash('sha256').update(bytes).digest('hex') !== staged.sha256) throw new Error('BOOTSTRAP_TARBALL_CHANGED');
    packages.push({ name, version, sha256: staged.sha256, data: bytes.toString('base64') });
    process.stdout.write(name + '@' + version + ' sha256=' + staged.sha256 + '\n');
  }
  await assertFullCheckReceipt(repositoryRoot, receipt);
  await writeFile(resolve(tmp, filename), JSON.stringify({
    schemaVersion: 1, commit, repository, runId, attempt, packages,
  }), { flag: 'wx' });
} finally {
  await rm(directory, { recursive: true, force: true });
}
