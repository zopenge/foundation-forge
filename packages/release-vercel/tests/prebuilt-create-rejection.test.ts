import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { ReleaseError } from '../src/node/errors.js';
import { publishPrebuiltCandidate } from '../src/node/prebuilt-publication.js';
import { prebuiltFixture } from './helpers/prebuilt-fixture.js';

const runId = '22222222-2222-2222-2222-222222222222';
const rejection = { attempts: 1, transmissions: 1, status: 429, authenticated: true, requestId: 'iad1::fixture-1234', retryAfter: '90' };
it.each([
  ['single authenticated refusal', rejection, 'rejected'],
  ['unverified origin', { ...rejection, authenticated: false }, 'unknown'],
  ['retry after a lost response', { ...rejection, attempts: 2 }, 'unknown'],
  ['replayed transmission', { ...rejection, transmissions: 2 }, 'unknown'],
  ['no request identifier', { ...rejection, requestId: '' }, 'unknown'],
  ['server error', { ...rejection, status: 500 }, 'unknown'],
  ['lost response', undefined, 'unknown'],
] as const)('binds only a confirmed denial and never replays a create after %s', async (_label, wire, effect) => {
  const f = await prebuiltFixture();
  try {
    const context = { ...f.context, prebuilt: { ...f.prebuilt, runId } };
    f.hooks.api = (_path, response) => ({ ...response, targets: { production: { id: 'dpl_previous' } } });
    f.hooks.created = async directory => {
      if (wire) await writeFile(resolve(directory, 'create-response.json'), JSON.stringify(wire));
      throw new ReleaseError('VERCEL_API', { step: 'prebuilt-create', exitCode: 1, termination: 'exit', createFailure: { reason: 'deploy_failed' } });
    };
    await expect(publishPrebuiltCandidate(context, 'publish')).rejects.toMatchObject({ code: 'VERCEL_API' });
    const state = f.snapshots.at(-1);
    expect(state).toMatchObject({ createEffect: effect, promoteEffect: 'not-attempted' });
    if (effect === 'rejected') expect(state?.createRejection).toMatchObject({ runId, sourceSha: f.sha, teamId: 'team_fixture',
      projectId: 'prj_fixture', productionDeploymentId: 'dpl_previous', artifactSha256: state?.artifactSha256,
      configSha256: state?.configSha256, requestId: rejection.requestId, retryAfterSeconds: 90, status: 429 });
    else expect(state?.createRejection).toBeUndefined();
    await expect(publishPrebuiltCandidate({ ...context, prebuilt: { ...context.prebuilt, state } }, 'publish'))
      .rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' });
    expect(f.counts()).toEqual({ creates: 1, promotions: 0 });
  } finally { await f.dispose(); }
});
