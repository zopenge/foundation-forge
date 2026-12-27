import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { resolve } from 'node:path';

import { readReleaseGitState } from './github-release.mjs';

const maxBytes = 64 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const validId = id => /^[1-9][0-9]*$/u.test(String(id)) && Number.isSafeInteger(Number(id));

export function bootstrapFilename(runId, attempt) {
  if (!validId(runId) || !validId(attempt)) throw new Error('BOOTSTRAP_RUN_INVALID');
  return 'bootstrap-' + runId + '-' + attempt + '.json';
}

// 只从公开仓库的 GitHub API 读取元数据。下载文件自身不能决定可信摘要或提交。
const metadata = url => new Promise((accept, reject) => {
  const req = get(url, {
    headers: { 'User-Agent': 'foundation-forge-bootstrap', Accept: 'application/vnd.github+json' },
    signal: globalThis.AbortSignal.timeout(60_000),
  }, response => {
    const chunks = [];
    let size = 0;
    response.on('error', reject);
    if (response.statusCode !== 200) {
      response.resume();
      reject(new Error('BOOTSTRAP_GITHUB_HTTP_' + response.statusCode));
      return;
    }
    response.on('data', chunk => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) response.destroy(new Error('BOOTSTRAP_METADATA_TOO_LARGE'));
      else chunks.push(chunk);
    });
    response.on('end', () => {
      try { accept(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('BOOTSTRAP_METADATA_INVALID')); }
    });
  });
  req.on('error', reject);
});

export function assertBootstrapRun(run, { runId, repository, commit, branch }) {
  if (String(run?.id) !== String(runId) || run.repository?.full_name !== repository
    || run.head_repository?.full_name !== repository || run.head_sha !== commit || run.head_branch !== branch
    || run.path !== '.github/workflows/package-verification.yml' || run.event !== 'workflow_dispatch'
    || run.status !== 'completed' || run.conclusion !== 'success') throw new Error('BOOTSTRAP_RUN_MISMATCH');
  return bootstrapFilename(run.id, run.run_attempt);
}

export function decodeBootstrapBundle(bytes, { artifact, run, targets }) {
  if (artifact?.expired !== false || artifact.workflow_run?.id !== run.id
    || artifact.workflow_run?.head_sha !== run.head_sha || artifact.name !== bootstrapFilename(run.id, run.run_attempt)
    || bytes.length > maxBytes || bytes.length !== artifact.size_in_bytes
    || 'sha256:' + sha256(bytes) !== artifact.digest) throw new Error('BOOTSTRAP_ARTIFACT_MISMATCH');
  const bundle = JSON.parse(bytes.toString('utf8'));
  if (bundle.schemaVersion !== 1 || bundle.commit !== run.head_sha || bundle.runId !== String(run.id)
    || bundle.attempt !== String(run.run_attempt) || bundle.repository !== run.repository.full_name
    || !Array.isArray(bundle.packages) || !targets.length || bundle.packages.length !== targets.length) {
    throw new Error('BOOTSTRAP_BUNDLE_MISMATCH');
  }
  const files = new Map();
  for (const target of targets) {
    const item = bundle.packages.find(value => value.name === target.name);
    if (!item || item.version !== target.version || item.version !== '0.1.0-rc.0'
      || files.has(target.name)) throw new Error('BOOTSTRAP_TARGETS_CHANGED');
    const data = Buffer.from(item.data, 'base64');
    if (!data.length || sha256(data) !== item.sha256) throw new Error('BOOTSTRAP_TARBALL_CHANGED');
    files.set(target.name, { data, sha256: item.sha256 });
  }
  return files;
}

export async function readBootstrapBundle({ model, policy, runId, names }) {
  if (!validId(runId)) throw new Error('BOOTSTRAP_RUN_INVALID');
  const { headSha: commit } = readReleaseGitState(model.repositoryRoot, policy.branch);
  const repository = policy.githubRepository;
  const url = 'https://api.github.com/repos/' + repository + '/actions/runs/' + runId;
  const [run, listing] = await Promise.all([metadata(url), metadata(url + '/artifacts')]);
  const name = assertBootstrapRun(run, { runId, repository, commit, branch: policy.branch });
  const artifacts = listing.artifacts.filter(item => item.name === name);
  if (artifacts.length !== 1) throw new Error('BOOTSTRAP_ARTIFACT_MISSING');
  const path = resolve(model.repositoryRoot, 'tmp', name);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('BOOTSTRAP_ARTIFACT_INVALID');
  const targets = model.packages.filter(pkg => names.includes(pkg.name));
  if (targets.length !== names.length) throw new Error('BOOTSTRAP_TARGETS_CHANGED');
  return decodeBootstrapBundle(await readFile(path), { artifact: artifacts[0], run, targets });
}

export async function stageBootstrapFile(files, directory, release) {
  const file = files.get(release.name);
  if (!file || sha256(file.data) !== file.sha256) throw new Error('BOOTSTRAP_TARBALL_CHANGED');
  const path = resolve(directory, file.sha256 + '.tgz');
  await writeFile(path, file.data, { flag: 'wx' });
  return { path, sha256: file.sha256 };
}
