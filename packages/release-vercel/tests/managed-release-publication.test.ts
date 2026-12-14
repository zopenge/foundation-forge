import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ReleaseTransport } from '../src/contracts.js';
import { configure, fixture, managedReleaseDiagnostics, run } from './helpers/managed-release-harness.js';
import { git } from './helpers/managed-fixture.js';
import { gitRoutingParameters } from './helpers/git-routing.js';

const { commandFailures, lifecycleFailures } = managedReleaseDiagnostics;

it('publishes the exact managed SHA to two real refs and runs frozen acceptance', { timeout: 720_000 }, async () => {
  const f = await fixture('component'), declared = 'https://github.com/fixture/repository.git';
  vi.stubEnv('GIT_CONFIG_PARAMETERS', gitRoutingParameters(f.root, f.remote, declared));
  git(f.cwd, 'remote', 'set-url', 'origin', declared);
  await writeFile(resolve(f.cwd, 'user-note'), 'unrelated');
  const sha = await configure(f, { git: { ...f.config.git, repository: 'github.com/fixture/repository' },
    acceptance: [{ command: 'node', args: ['-e', 'process.stdout.write(JSON.stringify([process.env.FORGE_RELEASE_COMMAND,process.env.FORGE_RELEASE_SHA,process.env.FORGE_RELEASE_URL,process.env.FORGE_RELEASE_DEPLOYMENT_ID]))'] }] });
  const deployment = { id: 'dpl_fixture', projectId: 'prj_fixture', target: 'production', readyState: 'READY', source: 'git',
    gitSource: { type: 'github', repoId: 101, org: 'fixture', repo: 'repository', sha, ref: 'main' }, url: 'fixture.vercel.app' };
  const transport: ReleaseTransport = { api: async path => {
    if (path.startsWith('/v9/projects')) return { id: 'prj_fixture', accountId: 'team_fixture', link: { type: 'github', org: 'fixture', repo: 'repository', repoId: 101, productionBranch: 'main', gitCredentialId: 'fixture', deployHooks: [] } };
    if (path.startsWith('/v6/deployments')) return { deployments: [deployment] };
    if (path.startsWith('/v13/deployments')) return deployment;
    if (path.startsWith('/v4/aliases')) return { alias: 'fixture.example.invalid', deploymentId: deployment.id, projectId: deployment.projectId };
    throw new Error('unexpected fixture API path');
  }, buildInfo: async () => ({ revision: sha }) };
  const report = await run({ cwd: f.cwd, command: 'publish', transport });
  expect(report, JSON.stringify({ error: report.error, lifecycleFailures, commandFailures })).toMatchObject({ ok: true,
    candidateSha: sha, stage: 'complete', effects: { developmentPush: 'pushed', releasePush: 'pushed' },
    processes: { status: 'closed' }, budget: { observationsComplete: true } });
  expect(f.ref('dev')).toBe(sha); expect(f.ref('main')).toBe(sha); expect(git(f.cwd, 'branch', '--show-current')).toBe('dev');
  expect(await readFile(resolve(f.cwd, 'user-note'), 'utf8')).toBe('unrelated');
  expect(JSON.parse(report.steps.find(step => step.name === 'acceptance:0')?.stdout ?? '')).toEqual(['publish', sha, f.config.vercel.productionUrl, deployment.id]);
  const receiptPath = resolve(f.cwd, 'state/release-slot/latest-publish.json'), anchorPath = resolve(f.cwd, 'state/forge-vercel-release/managed.json');
  const receipt = await readFile(receiptPath), anchor = await readFile(anchorPath);
  await configure(f, { vercel: { ...f.config.vercel, projectId: 'prj_changed' }, acceptance: [{ command: 'node', args: ['-e', 'process.exit(99)'] }] });
  const verified = await run({ cwd: f.cwd, command: 'verify', transport });
  expect(verified, JSON.stringify(verified.error)).toMatchObject({ ok: true, candidateSha: sha, processes: { status: 'closed' } });
  expect(JSON.parse(verified.steps.find(step => step.name === 'acceptance:0')?.stdout ?? '')).toEqual(['verify', sha, 'https://fixture.example.invalid', deployment.id]);
  expect(verified.steps.some(step => step.name === 'install' || step.name.startsWith('push:'))).toBe(false);
  expect(await readFile(receiptPath)).toEqual(receipt); expect(await readFile(anchorPath)).toEqual(anchor);
  expect(f.ref('dev')).toBe(sha); expect(f.ref('main')).toBe(sha);
});
