import './helpers/publication-input.js';
import { fixture, runRelease } from './helpers/completion-publication-fixture.js';
import { fullReleaseIntegration } from './helpers/full-release-integration.js';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect } from 'vitest';
import { git } from './helpers/managed-fixture.js';

fullReleaseIntegration('retries a failed production completion through the public entry without repeating publication', async () => {
  const value = await fixture({ mode: 'fail' }, 'component');
  const failed = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
  expect(failed, JSON.stringify(failed.error)).toMatchObject({ ok: false, error: { code: 'COMPLETION_FAILED' },
    processes: { status: 'closed' }, prebuilt: { createEffect: 'accepted', promoteEffect: 'accepted', promotionVerified: true },
    completion: { status: 'failed', attempts: [{ status: 'failed', jobs: [{ status: 'failed' }] }] } });
  const receipt = await readFile(resolve(value.cwd, 'state/release-slot/latest-publish.json'));
  const status = await runRelease({ command: 'status', cwd: value.cwd, sha: value.sha, transport: value.transport });
  expect(status, JSON.stringify(status.error)).toMatchObject({ ok: false, completion: { status: 'failed' },
    processes: { status: 'closed' }, error: { code: 'RECOVERY_REQUIRED', details: { reason: 'COMPLETION_PENDING' } } });
  expect(git(resolve(value.cwd, 'state/release-slot/checkout'), 'rev-parse', 'HEAD')).toBe(value.sha);
  expect(await readFile(resolve(value.cwd, 'state/release-slot/latest-publish.json'))).toEqual(receipt);
  expect(await value.counts()).toEqual({ creates: 1, promotions: 1, assignments: 1 });
  expect(await value.results()).toHaveLength(1);
  await writeFile(value.control, 'ok');
  const resumed = await runRelease({ command: 'verify', cwd: value.cwd, sha: value.sha, retryCompletion: true, transport: value.transport });
  expect(resumed, JSON.stringify(resumed.error)).toMatchObject({ ok: true, candidateSha: value.sha,
    completion: { status: 'completed', publicationRunId: failed.runId } });
  expect(resumed.completion?.attempts).toHaveLength(2);
  expect(resumed.completion?.attempts[0]).toEqual(failed.completion?.attempts[0]);
  expect(resumed.completion?.attempts[1]).toMatchObject({ runId: resumed.runId, status: 'completed' });
  expect(await value.results()).toHaveLength(2);
  expect(await value.counts()).toEqual({ creates: 1, promotions: 1, assignments: 1 });
  expect(await readFile(resolve(value.cwd, 'state/release-slot/latest-publish.json'))).toEqual(receipt);
  expect(git(resolve(value.cwd, 'state/release-slot/checkout'), 'rev-parse', 'HEAD')).toBe(value.sha);
}, 300_000);
