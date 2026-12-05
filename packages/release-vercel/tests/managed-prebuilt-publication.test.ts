import { cacheFixtureManagementQueries, fixtureWithManagementCache } from './helpers/prebuilt-publication-fixture.js';
import { git } from './helpers/managed-fixture.js';
import { preparePrebuiltRelease, publishPreparedPrebuiltRelease, runRelease } from '../src/node.js';
import { ReleaseError } from '../src/node/errors.js';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

describe('managed prebuilt candidate recovery through public entry', () => {
  it('re-seals the prepared artifact on a fresh checkout and promotes only the original deployment', async () => {
    const value = await fixtureWithManagementCache();
    const transport = { ...value.transport, api: async (path: string, signal: AbortSignal) => {
      if (path.startsWith('/v4/aliases/') && value.promotions() === 0)
        return { alias: 'fixture.example.invalid', projectId: 'prj_fixture', deploymentId: 'dpl_previous' };
      const answer = await value.transport.api(path, signal);
      return path.startsWith('/v9/projects/') && answer && typeof answer === 'object'
        ? { ...answer, ssoProtection: { deploymentType: 'all_except_custom_domains' } } : answer;
    } };
    const staged = await preparePrebuiltRelease({ cwd: value.cwd, transport });
    expect(staged, JSON.stringify(staged.error)).toMatchObject({ ok: true, stage: 'complete',
      prebuilt: { deploymentId: 'dpl_candidate', stagedPredecessorId: 'dpl_previous', promoteEffect: 'not-attempted' } });
    expect(value.promotions()).toBe(0);
    const { prebuilt: candidate, executionRoot } = staged;
    assert(candidate && executionRoot);
    const prepareFresh = (name: string) => {
      const cwd = resolve(value.root, name);
      git(value.root, 'clone', '--branch', 'dev', '--', value.cwd, cwd);
      git(cwd, 'remote', 'set-url', 'origin', value.remote);
      cacheFixtureManagementQueries(cwd);
      return cwd;
    };
    const copyOutput = async (target: string) => {
      await cp(resolve(executionRoot, '.vercel/output'), target, { recursive: true, force: false, errorOnExist: true });
    };
    const tampered = await publishPreparedPrebuiltRelease({ cwd: prepareFresh('tampered-runner'), transport,
      candidate, restoreOutput: async target => {
        await copyOutput(target);
        await writeFile(resolve(target, 'static/index.html'), 'different artifact');
      } });
    expect(tampered).toMatchObject({ ok: false, error: { code: 'ARTIFACT_CHANGED' } });
    expect(value.promotions()).toBe(0);
    const published = await publishPreparedPrebuiltRelease({ cwd: prepareFresh('cutover-runner'), transport,
      candidate, restoreOutput: copyOutput });
    expect(published, JSON.stringify(published.error)).toMatchObject({ ok: true, candidateSha: value.sha,
      prebuilt: { deploymentId: 'dpl_candidate', promotionVerified: true } });
    expect(published.steps.map(step => step.name)).not.toContain('prepare:0');
    expect(published.steps.map(step => step.name)).not.toContain('check:0');
    expect(await value.creates()).toBe(1);
    expect(value.promotions()).toBe(1);
  }, 300_000);
it('publishes once and observes the saved exact ID through status and verify without Git integration', async () => {
    const value = await fixtureWithManagementCache();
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
it('observes an accepted promotion with a lost response and never promotes the candidate twice', async () => {
    const value = await fixtureWithManagementCache(); value.hooks.promote = () => { throw new ReleaseError('VERCEL_API'); };
    const failed = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
    let receiptDiagnostic: unknown;
    // 只在未到达预期阶段时读取本fixture回执，保留锁释放等收尾之前的主体首错。
    if (!failed.prebuilt && failed.recovery) {
      try {
        const receipt = JSON.parse(await readFile(failed.recovery.reportPath, 'utf8')) as { report: { error?: unknown; stage?: unknown } };
        receiptDiagnostic = { error: receipt.report.error, stage: receipt.report.stage };
      } catch (error) { receiptDiagnostic = { readError: error instanceof Error ? error.message : String(error) }; }
    }
    expect(failed, JSON.stringify({ error: failed.error, stage: failed.stage, processes: failed.processes, budget: failed.budget,
      steps: failed.steps.map(({ name, ok, durationMs, exitCode }) => ({ name, ok, durationMs, exitCode })), receiptDiagnostic }))
      .toMatchObject({ ok: false, prebuilt: { deploymentId: 'dpl_candidate', promoteEffect: 'unknown' } });
    delete value.hooks.promote;
    const observed = await runRelease({ command: 'status', cwd: value.cwd, transport: value.transport });
    expect(observed, JSON.stringify(observed.error)).toMatchObject({ ok: true, deployment: { id: 'dpl_candidate' } });
    const resumed = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
    expect(resumed, JSON.stringify(resumed.error)).toMatchObject({ ok: true, prebuilt: { deploymentId: 'dpl_candidate', promotionVerified: true } });
    expect(await value.creates()).toBe(1); expect(value.promotions()).toBe(1);
  }, 300_000);
});
