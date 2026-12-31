import './helpers/publication-input.js';
import { boundary, fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { vercelInvocation } from '../src/node/execution.js';
import { reconcileUnpromotedCreate, runRelease } from '../src/node.js';
import type { ReleaseTransport } from '../src/contracts.js';

it('checks an earlier completed publication from another checkout before abandoning an unknown first creation', async () => {
  const f = await fixtureWithComponentQueries(), projectId = 'prj_fixture', teamId = 'team_fixture';
  const deploymentId = 'dpl_predecessor', sha = '7'.repeat(40), configSha256 = 'b'.repeat(64), artifactSha256 = 'c'.repeat(64);
  const context = { teamId, projectId, deploymentId, sourceSha: sha, configSha256, artifactSha256 };
  const runId = '0e01d996-60eb-42f5-95da-7059dbe4e5c5';
  const report = { schemaVersion: 2, runId, command: 'publish', ok: true, candidateSha: sha, configSha256,
    prebuilt: { ...context, acceptanceVerified: true, promotionVerified: true },
    deployment: { sha, id: deploymentId, projectId, state: 'READY' }, processes: { status: 'closed' },
    effects: { deploymentCreate: 'accepted', deploymentPromote: 'accepted' }, completion: { status: 'completed', context } };
  const save = async (name: string, original: unknown) => {
    const file = resolve(f.root, name + '.json');
    await writeFile(file, JSON.stringify({ report: original }), { flag: 'wx' });
    return file;
  };
  const good = await save('complete', report), invalid = await Promise.all([
    { ...report, ok: false }, { ...report, deployment: { ...report.deployment, id: 'dpl_other' } },
    { ...report, processes: { status: 'unknown' } }, { ...report, completion: { status: 'pending' } },
    { ...report, prebuilt: { ...report.prebuilt, promotionVerified: false } },
  ].map((item, index) => save('invalid-' + index, item)));
  boundary.mode = 'lost-response';
  const failed = await runRelease({ cwd: f.cwd, command: 'publish', transport: f.transport });
  expect(failed.effects.deploymentCreate).toBe('unknown');
  if (!failed.runId) throw Error('MISSING_RUN');
  const transport: ReleaseTransport = {
    api: async path => {
      if (path.startsWith('/v9/projects/')) return { id: projectId, accountId: teamId,
        ssoProtection: { deploymentType: 'all_except_custom_domains' }, targets: { production: { id: deploymentId } } };
      if (path.startsWith('/v4/aliases/')) return { projectId, alias: 'fixture.example.invalid', updatedAt: 2, deploymentId };
      if (path.startsWith('/v13/deployments/')) return { projectId, ownerId: teamId, id: deploymentId,
        readyState: 'READY', target: 'production', createdAt: 1, meta: { githubCommitSha: sha } };
      if (path.startsWith('/v6/deployments?')) return { deployments: [], pagination: { count: 0, next: null } };
      throw Error('unexpected request');
    },
    buildInfo: async url => url.endsWith('/build-info.json') ? { revision: sha } : { schemaVersion: 1, sourceSha: sha, configSha256, artifactSha256 },
  };
  const input = { cwd: f.cwd, runId: failed.runId, transport, apply: true };
  await expect(reconcileUnpromotedCreate(input)).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });
  for (const predecessorReceipt of [...invalid, await save('late', report)]) {
    await expect(reconcileUnpromotedCreate({ ...input, predecessorReceipt })).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });
  }
  const result = await reconcileUnpromotedCreate({ ...input, predecessorReceipt: good });
  expect(result).toMatchObject({ runId: failed.runId, productionDeploymentId: deploymentId, productionSha: sha, productionArtifactSha256: artifactSha256 });
  expect(await reconcileUnpromotedCreate({ ...input, predecessorReceipt: good })).toEqual(result);
  expect(await f.creates()).toBe(1);
  expect(f.promotions()).toBe(0);
}, 180_000);

it('closes only a stopped, unpromoted intent against an unchanged verified predecessor without replaying it', async () => {
  expect(vi.isMockFunction(vercelInvocation)).toBe(true);
  expect(reconcileUnpromotedCreate).toBeTypeOf('function');
  const f = await fixtureWithComponentQueries();
  const options = { command: 'publish', cwd: f.cwd, transport: f.transport } as const;
  const previous = await runRelease(options);
  expect(previous, JSON.stringify(previous.error)).toMatchObject({ ok: true, prebuilt: { promotionVerified: true } });
  const productionDeploymentId = previous.prebuilt?.deploymentId;
  if (!productionDeploymentId) throw Error('MISSING_PREDECESSOR');
  await writeFile(resolve(f.cwd, 'source.txt'), 'another commit'); f.commit();
  boundary.mode = 'lost-response';
  const failed = await runRelease(options);
  expect(failed, JSON.stringify(failed.error)).toMatchObject({ ok: false, stage: 'deployment',
    effects: { deploymentCreate: 'unknown', deploymentPromote: 'not-attempted' } });
  const runId = failed.runId;
  if (!runId) throw Error('MISSING_RUN');
  const archive = resolve(f.cwd, 'state/release-slot/history', runId + '.json');
  const original = await readFile(archive);
  const projectId = 'prj_fixture', accountId = 'team_fixture';
  let change = '';
  const transport: ReleaseTransport = {
    api: async path => {
      if (path.startsWith('/v9/projects/')) return { id: projectId, accountId,
        ssoProtection: { deploymentType: 'all_except_custom_domains' }, latestDeployment: { id: productionDeploymentId } };
      if (path.startsWith('/v4/aliases/')) return { projectId, alias: 'fixture.example.invalid', updatedAt: Date.parse(previous.finishedAt),
        deploymentId: change === 'moved' ? 'dpl_other' : productionDeploymentId };
      if (path.startsWith('/v13/deployments/')) return { projectId, ownerId: accountId, id: productionDeploymentId,
        readyState: 'READY', target: 'production', createdAt: Date.parse(previous.startedAt), meta: { githubCommitSha: previous.candidateSha } };
      if (path.startsWith('/v6/deployments?')) return { deployments: change === 'new' ? [{ id: 'dpl_other' }] : [],
        pagination: { count: 0, next: change === 'truncated' ? 5 : null } };
      throw Error('UNEXPECTED_REQUEST');
    },
    buildInfo: async url => url.endsWith('/build-info.json') ? { revision: previous.candidateSha } : {
      schemaVersion: 1, sourceSha: previous.candidateSha, configSha256: previous.configSha256,
      artifactSha256: change === 'marker' ? '0'.repeat(64) : previous.prebuilt?.artifactSha256 },
  };
  const input = { cwd: f.cwd, runId, productionDeploymentId, transport };
  for (change of ['moved', 'new', 'truncated', 'marker']) {
    await expect(reconcileUnpromotedCreate({ ...input, apply: true })).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });
  }
  change = '';
  await expect(reconcileUnpromotedCreate({ ...input, runId: '0'.repeat(36) })).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });
  await expect(reconcileUnpromotedCreate({ ...input, productionDeploymentId: 'dpl_unrelated' })).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });
  const plan = await reconcileUnpromotedCreate({ cwd: f.cwd, runId, transport });
  expect(plan).toMatchObject({ runId, productionDeploymentId, sourceSha: failed.candidateSha, artifactSha256: failed.prebuilt?.artifactSha256 });
  const recorded = await reconcileUnpromotedCreate({ ...input, apply: true });
  expect(await reconcileUnpromotedCreate({ ...input, apply: true })).toEqual(recorded);
  expect(await readFile(archive)).toEqual(original);
  expect(await f.creates()).toBe(2); expect(f.promotions()).toBe(1);
  boundary.mode = 'ok';
  const fresh = await runRelease(options);
  expect(fresh, JSON.stringify(fresh.error)).toMatchObject({ ok: true, candidateSha: failed.candidateSha });
  expect(fresh.runId).not.toBe(runId);
  expect(await readFile(archive)).toEqual(original);
}, 240_000);
