import { cacheFixtureManagementQueries, fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { windowsCoreReleaseCoverage } from './helpers/full-release-integration.js';
import { git } from './helpers/managed-fixture.js';
import { preparePrebuiltRelease, publishPreparedPrebuiltRelease } from '../src/node.js';
import { cp } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/node/managed-checkout.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/node/managed-checkout.js')>();
  return { ...actual, prepareEnvironment: (...args: Parameters<typeof actual.prepareEnvironment>) => {
    const [session, options] = args;
    // 常规 Windows CI 仍实际安装并准备首个候选。第二个 checkout 只恢复已封存制品。
    if (windowsCoreReleaseCoverage && options?.runPreparation === false) return actual.assertCheckoutFrozen(session);
    return actual.prepareEnvironment(...args);
  } };
});

describe('managed prebuilt candidate recovery through public entry', () => {
  it('re-seals the prepared artifact on a fresh checkout and promotes only the original deployment', async () => {
    const value = await fixtureWithComponentQueries();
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
    expect(staged.steps.find(step => step.name === 'install')).toMatchObject({ ok: true, exitCode: 0 });
    expect(value.promotions()).toBe(0);
    const { prebuilt: candidate, executionRoot } = staged;
    assert(candidate && executionRoot);
    const cwd = resolve(value.root, 'cutover-runner');
    git(value.root, 'clone', '--branch', 'dev', '--', value.cwd, cwd);
    git(cwd, 'remote', 'set-url', 'origin', value.remote);
    cacheFixtureManagementQueries(cwd);
    const copyOutput = async (target: string) => {
      await cp(resolve(executionRoot, '.vercel/output'), target, { recursive: true, force: false, errorOnExist: true });
    };
    const published = await publishPreparedPrebuiltRelease({ cwd, transport, candidate, restoreOutput: copyOutput });
    expect(published, JSON.stringify(published.error)).toMatchObject({ ok: true, candidateSha: value.sha,
      prebuilt: { deploymentId: 'dpl_candidate', promotionVerified: true } });
    if (!windowsCoreReleaseCoverage) expect(published.steps.find(step => step.name === 'install')).toMatchObject({ ok: true, exitCode: 0 });
    expect(published.steps.map(step => step.name)).not.toContain('prepare:0');
    expect(published.steps.map(step => step.name)).not.toContain('check:0');
    expect(await value.creates()).toBe(1);
    expect(value.promotions()).toBe(1);
  }, 300_000);
});
