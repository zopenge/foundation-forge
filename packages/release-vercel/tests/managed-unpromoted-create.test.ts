import './helpers/publication-input.js';
import { boundary, fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { vercelInvocation } from '../src/node/execution.js';
import { reconcileUnpromotedCreate, runRelease } from '../src/node.js';
import type { ReleaseTransport } from '../src/contracts.js';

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
