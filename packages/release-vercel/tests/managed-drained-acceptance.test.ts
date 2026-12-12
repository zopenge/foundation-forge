import { fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { windowsCoreReleaseCoverage } from './helpers/full-release-integration.js';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { ReleaseConfig, ReleaseReport } from '../src/contracts.js';
import { runRelease } from '../src/node.js';
import { Execution } from '../src/node/execution.js';
import { ReleaseError } from '../src/node/errors.js';
import { openManagedSlot } from '../src/node/managed-paths.js';
import { retirementCessation } from '../src/node/retirement-record.js';
import type { ManagedState } from '../src/node/managed-state-contracts.js';
import type { RetirementRecord } from '../src/node/retirement-contracts.js';

it.runIf(process.platform === 'win32' && process.arch === 'x64')('releases drained acceptance locally and resumes only the original prebuilt candidate', async () => {
  const value = await fixtureWithComponentQueries();
  const configPath = resolve(value.cwd, 'release.config.json'), marker = resolve(value.root, 'acceptance-started.txt');
  const config = JSON.parse(await readFile(configPath, 'utf8')) as ReleaseConfig;
  const writer = 'setInterval(()=>require("node:fs").appendFileSync(process.argv[1],"x"),100)';
  const parent = `const fs=require('node:fs');const path=process.argv[1];if(fs.existsSync(path)){if(process.argv[2]==='fail-once'&&fs.readFileSync(path,'utf8')!=='retried'){fs.writeFileSync(path,'retried');process.exit(17)}process.exit(0)}const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(writer)},path],{stdio:'ignore',detached:true,windowsHide:true});child.unref();setInterval(()=>{if(fs.existsSync(path))process.exit(1)},100)`;
  const retryMode = windowsCoreReleaseCoverage ? 'resume' : 'fail-once';
  await writeFile(configPath, JSON.stringify({ ...config, acceptance: [...config.acceptance, { command: 'node', args: ['-e', parent, marker, retryMode] }],
    completion: { idempotent: true, jobs: [{ command: 'node', args: ['-e', 'process.exit(0)'] }] } }));
  const sha = value.commit();
  const failed = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
  expect(failed, JSON.stringify(failed.error)).toMatchObject({ ok: false, candidateSha: sha, stage: 'acceptance', processes: { status: 'unknown' },
    effects: { deploymentCreate: 'accepted', deploymentPromote: 'not-attempted' },
    error: { code: 'PROCESS_STATE_UNKNOWN', details: { reason: 'CLOSURE_UNPROVEN', step: 'acceptance:1', exitCode: 1,
      termination: 'termination-failure', scopeReason: 'descendants-remained', empty: true, identified: true } } });
  const { runId, configSha256, prebuilt } = failed;
  if (!runId || !configSha256 || !prebuilt?.deploymentId) throw new Error('bound failed publication required');
  const binding = { runId, sha, configSha256, artifactSha256: prebuilt.artifactSha256, deploymentId: prebuilt.deploymentId };
  const slot = resolve(value.cwd, 'state/release-slot');
  const statePath = resolve(slot, 'state.json'), receiptPath = resolve(slot, 'latest-publish.json'), lockPath = resolve(slot, 'run.lock');
  const anchorPath = resolve(value.cwd, 'state/forge-vercel-release/managed.json');
  const state = await readFile(statePath, 'utf8'), receipt = await readFile(receiptPath, 'utf8');
  const lock = await readFile(lockPath, 'utf8'), anchor = await readFile(anchorPath, 'utf8');
  const terminal = await readFile(resolve(slot, 'terminal.json'), 'utf8');
  const recovery = await runRelease({ command: 'recover', cwd: value.cwd });
  expect(recovery).toMatchObject({ ok: false, error: { code: 'PROCESS_STATE_UNKNOWN', details: { reason: 'CLOSURE_UNPROVEN' } } });
  expect(await readFile(lockPath, 'utf8')).toBe(lock);
  const output = resolve(slot, 'checkout/.vercel/output/static/index.html'), sealed = await readFile(output);
  await writeFile(output, 'changed');
  try {
    const changed = await runRelease({ command: 'retire', cwd: value.cwd, runId });
    expect(changed).toMatchObject({ ok: false, error: { code: 'ARTIFACT_CHANGED' } });
    expect(await readFile(lockPath, 'utf8')).toBe(lock);
  } finally { await writeFile(output, sealed); }
  const retired = await runRelease({ command: 'retire', cwd: value.cwd, runId });
  expect(retired, JSON.stringify(retired.error)).toMatchObject({ ok: true, runId, processes: { status: 'closed' }, effects: failed.effects,
    retirement: { status: 'retired', historicalVerification: 'unknown', cessation: 'recorded-empty-drained-scope' } });
  const archivePath = resolve(slot, 'retired', `${runId}.json`), archiveText = await readFile(archivePath, 'utf8');
  const archive = JSON.parse(archiveText) as RetirementRecord;
  expect(archive).toMatchObject({ snapshot: { state, publish: receipt, lock, anchor }, final: { observation: { owner: 'inactive', processes: 'closed' } } });
  expect(archive.snapshot.terminal?.text).toBe(terminal);
  expect(await readFile(resolve(slot, 'terminal.json'), 'utf8')).toBe(terminal);
  const original = JSON.parse(state) as ManagedState, last = original.processes.at(-1);
  const closure = last?.closure, owned = closure?.ownedScope;
  if (!last || !closure || owned?.status !== 'unknown') throw new Error('native terminal result required');
  const withoutClosure = { ...last }; delete withoutClosure.closure;
  for (const replacement of [withoutClosure, { ...last, closure: { ...closure, ownedScope: { ...owned, empty: false } } }]) {
    const altered = { ...original, processes: [...original.processes.slice(0, -1), replacement] };
    expect(retirementCessation(altered, { ...archive.snapshot, state: JSON.stringify(altered) })).toBeUndefined();
  }
  for (const altered of [
    { ...original, effects: { ...original.effects, releasePush: 'unknown' as const } },
    { ...original, prebuilt: { ...prebuilt, artifactSha256: '0'.repeat(64) } },
  ]) expect(retirementCessation(altered, { ...archive.snapshot, state: JSON.stringify(altered) })).toBeUndefined();
  expect(retirementCessation(original, { ...archive.snapshot, anchor: '{}' })).toBeUndefined();
  await expect(readFile(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  const observed = await runRelease({ command: 'status', cwd: value.cwd, transport: value.transport });
  expect(observed, JSON.stringify(observed.error)).toMatchObject({ ok: true, runId, candidateSha: sha, configSha256, processes: { status: 'closed' }, prebuilt,
    retirement: { status: 'retired', origin: 'recorded-run-host', historicalVerification: 'unknown', cessation: 'recorded-empty-drained-scope', archivePath },
    recovery: { reportPath: receiptPath, reportExists: true, observation: { owner: 'inactive', processes: 'closed' } } });

  for (const command of ['check', 'publish', 'verify'] as const) {
    const blocked = await runRelease({ command, cwd: value.cwd, transport: value.transport });
    expect(blocked, JSON.stringify(blocked.error)).toMatchObject({ ok: false, error: { code: 'RECOVERY_REQUIRED', details: { reason: 'PREBUILT_ACCEPTANCE_RESUME_REQUIRED' } } });
  }
  const wrong = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport,
    resumePrebuilt: { ...binding, deploymentId: 'dpl_other' } });
  expect(wrong).toMatchObject({ ok: false, error: { code: 'RECOVERY_REQUIRED' } });
  expect(await readFile(statePath, 'utf8')).toBe(state);
  expect(await readFile(receiptPath, 'utf8')).toBe(receipt);
  expect(await readFile(anchorPath, 'utf8')).toBe(anchor);
  expect(await value.creates()).toBe(1);
  expect(value.promotions()).toBe(0);

  const resume = (resumePrebuilt: typeof binding) => runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport, resumePrebuilt });
  let verified: ReleaseReport;
  if (windowsCoreReleaseCoverage) {
    verified = await resume(binding);
  } else {
    // 完整验收额外叠加再次验收失败和部署应答丢失，继续验证从替换回执恢复。
    const retry = await resume(binding);
    expect(retry, JSON.stringify(retry.error)).toMatchObject({ ok: false, stage: 'acceptance', processes: { status: 'closed' },
      error: { code: 'ACCEPTANCE_FAILED' }, prebuilt });
    if (!retry.runId) throw new Error('closed retry receipt required');
    const blockedAfterRetry = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
    expect(blockedAfterRetry).toMatchObject({ ok: false, error: { code: 'RECOVERY_REQUIRED', details: { reason: 'PREBUILT_ACCEPTANCE_RESUME_REQUIRED' } } });
    value.hooks.promote = () => { throw new ReleaseError('VERCEL_API', { reason: 'PROMOTION_RESPONSE_LOST' }); };
    const resumed = await resume({ ...binding, runId: retry.runId });
    expect(resumed, JSON.stringify(resumed.error)).toMatchObject({ ok: false, candidateSha: sha, stage: 'promote',
      prebuilt: { deploymentId: binding.deploymentId, artifactSha256: binding.artifactSha256, acceptanceVerified: true,
        promoteEffect: 'unknown', promotionVerified: false }, processes: { status: 'closed' } });
    expect(resumed.runId).not.toBe(runId);
    expect(resumed.steps.map(step => step.name)).toEqual(expect.arrayContaining(['acceptance:0', 'acceptance:1']));
    expect(resumed.steps.map(step => step.name)).not.toContain('prebuilt-create');
    verified = await runRelease({ command: 'verify', cwd: value.cwd, sha, retryCompletion: true, transport: value.transport });
  }
  expect(verified, JSON.stringify(verified.error)).toMatchObject({ ok: true, deployment: { id: binding.deploymentId },
    prebuilt: { promotionVerified: true, artifactSha256: binding.artifactSha256 }, completion: { status: 'completed' } });
  expect(verified.steps.map(step => step.name)).toEqual(expect.arrayContaining(['acceptance:0', 'acceptance:1', 'completion:0']));
  expect(verified.steps.map(step => step.name)).not.toContain('prebuilt-create');
  expect(verified.runId).not.toBe(runId);
  expect(await value.creates()).toBe(1);
  expect(value.promotions()).toBe(1);
  expect(await readFile(archivePath, 'utf8')).toBe(archiveText);
  if (!windowsCoreReleaseCoverage) {
    const checked = await runRelease({ command: 'check', cwd: value.cwd, transport: value.transport });
    expect(checked, JSON.stringify(checked.error)).toMatchObject({ ok: true, slotId: failed.slotId });
    expect(checked.runId).toBeDefined();
    expect(checked.runId).not.toBe(verified.runId);
    return;
  }
  const next = await openManagedSlot(original.source, new Execution(value.cwd, original.source.config, undefined, []));
  try {
    expect(next.slotId).toBe(failed.slotId);
    expect(next.runId).not.toBe(verified.runId);
  } finally { await next.lock.release(); }
}, 120_000);
