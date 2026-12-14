import './helpers/publication-input.js';
import { fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';
import { fullReleaseIntegration } from './helpers/full-release-integration.js';
import { runRelease } from '../src/node.js';
import { ReleaseError } from '../src/node/errors.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect } from 'vitest';

describe('managed prebuilt candidate recovery through public entry', () => {
  fullReleaseIntegration('recovers a lost promotion response and verifies the same publication without rewriting it', async () => {
    const value = await fixtureWithComponentQueries(); value.hooks.promote = () => { throw new ReleaseError('VERCEL_API'); };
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
    await expectBlockedCandidateStatus(value, failed, 'promote');
    const observed = await runRelease({ command: 'status', cwd: value.cwd, transport: value.transport });
    expect(observed, JSON.stringify(observed.error)).toMatchObject({ ok: true, deployment: { id: 'dpl_candidate' } });
    const resumed = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
    expect(resumed, JSON.stringify(resumed.error)).toMatchObject({ ok: true, processes: { status: 'closed' },
      prebuilt: { deploymentId: 'dpl_candidate', promotionVerified: true } });
    const receiptPath = resolve(value.cwd, 'state/release-slot/latest-publish.json');
    const before = await readFile(receiptPath);
    for (const command of ['status', 'verify'] as const) {
      const verified = await runRelease({ command, cwd: value.cwd, transport: value.transport });
      expect(verified, JSON.stringify(verified.error)).toMatchObject({ ok: true, candidateSha: value.sha, deployment: { id: 'dpl_candidate' } });
    }
    expect(await readFile(receiptPath)).toEqual(before);
    expect(await value.creates()).toBe(1); expect(value.promotions()).toBe(1);
    expect(value.paths.every(path => !path.startsWith('/v6/deployments'))).toBe(true);
    expect(value.ref('dev')).toBe(value.initial); expect(value.ref('main')).toBe(value.initial);
  }, 300_000);
});
