import { fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { runRelease } from '../src/node.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('managed prebuilt candidate recovery through public entry', () => {
  it('publishes once and observes the saved exact ID through status and verify without Git integration', async () => {
    const value = await fixtureWithComponentQueries();
    const published = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
    expect(published, JSON.stringify(published.error)).toMatchObject({ ok: true, processes: { status: 'closed' },
      prebuilt: { deploymentId: 'dpl_candidate', promotionVerified: true } });
    const before = await readFile(resolve(value.cwd, 'state/release-slot/latest-publish.json'));
    for (const command of ['status', 'verify'] as const) {
      const observed = await runRelease({ command, cwd: value.cwd, transport: value.transport });
      expect(observed, JSON.stringify(observed.error)).toMatchObject({ ok: true, candidateSha: value.sha, deployment: { id: 'dpl_candidate' } });
    }
    expect(await readFile(resolve(value.cwd, 'state/release-slot/latest-publish.json'))).toEqual(before);
    expect(await value.creates()).toBe(1); expect(value.promotions()).toBe(1);
    expect(value.paths.every(path => !path.startsWith('/v6/deployments'))).toBe(true);
    expect(value.ref('dev')).toBe(value.initial); expect(value.ref('main')).toBe(value.initial);
  }, 300_000);
});
