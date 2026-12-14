import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { ReleaseTransport } from '../src/contracts.js';
import { configure, fixture, managedReleaseDiagnostics, run, scopeObservation } from './helpers/managed-release-harness.js';
import { git } from './helpers/managed-fixture.js';

const { backendFailures, backendInjection, checkoutPreparation, lifecycleFailures } = managedReleaseDiagnostics;

it.runIf(process.platform === 'win32' && process.arch === 'x64')('records a controlled backend rejection through the real provider and supervisor', async () => {
  const { createWindowsOwnedProcessScopeProvider, createWindowsNativeProcessIdentityReader } = await import('@openge/forge-process-control-node');
  backendInjection.armed = true;
  const scope = createWindowsOwnedProcessScopeProvider().start({ command: process.execPath, args: ['-e', 'process.stdout.write("probe")'],
    environment: process.env, binding: 'backend-observer-fixture', startupTimeoutMs: 2000, terminationTimeoutMs: 1000 });
  try {
    const identity = await createWindowsNativeProcessIdentityReader().readIdentity({ pid: await scope.rootPid });
    if (identity.status !== 'FOUND') throw new Error('fixture root absent');
    await scope.bind(identity.identity); await scope.authorize();
    expect(await scope.completion).toMatchObject({ exitCode: 0, closure: { status: 'unknown', reason: 'provider-failed', empty: true } });
    expect(backendFailures).toMatchObject([{ method: 'empty', rootExited: false, code: 'PROCESS_SCOPE_UNKNOWN', stage: 'FIXTURE_BACKEND_REJECTION', nativeCode: 1234 }]);
    expect(backendFailures).toHaveLength(1);
  } finally { backendInjection.armed = false; await scope.dispose(); }
});
it('checks an unpublished committed input in a real independent checkout, preserving unrelated files', { timeout: 180_000 }, async ({ task }) => {
  const f = await fixture('component'); const unrelated = resolve(f.cwd, 'user-file'); await writeFile(unrelated, 'do not change');
  const sha = await configure(f, { checks: [{ command: 'node', args: ['-e', 'process.stdout.write(JSON.stringify({cwd:process.cwd(),sha:require("node:child_process").execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8",windowsHide:true}).trim(),intent:process.env.FORGE_RELEASE_COMMAND,frozen:process.env.FORGE_RELEASE_SHA}))'] }] });
  const transport: ReleaseTransport = { api: async () => { throw new Error('check must not query Vercel'); }, buildInfo: async () => { throw new Error('check must not fetch online'); } };
  const report = await run({ cwd: f.cwd, command: 'check', transport });
  task.meta.fixtureCheckout = { ...checkoutPreparation };
  if (!report.ok) process.stderr.write(`managed-check command diagnostics: ${JSON.stringify(lifecycleFailures)}\n`);
  expect(report, JSON.stringify({ error: report.error, steps: report.steps, checkoutPreparation, lifecycleFailures, backendFailures,
    members: scopeObservation?.members })).toMatchObject({ ok: true, schemaVersion: 2, candidateSha: sha, stage: 'complete', processes: { status: 'closed' } });
  expect(report.executionRoot).toBe(resolve(f.cwd, 'state/release-slot/checkout'));
  expect(report.timing).toMatchObject({ stages: expect.arrayContaining([
    expect.objectContaining({ stage: 'checkout', durationMs: expect.any(Number) }),
    expect.objectContaining({ stage: 'install', durationMs: expect.any(Number) }),
    expect.objectContaining({ stage: 'checks', durationMs: expect.any(Number) }),
    expect.objectContaining({ stage: 'finalize', durationMs: expect.any(Number) }),
  ]), disk: { observations: expect.any(Number), durationMs: expect.any(Number) } });
  expect(report.timing?.stages.reduce((total, stage) => total + stage.durationMs, 0)).toBe(report.timing?.elapsedMs);
  expect(report.timing?.disk.observations).toBeGreaterThan(report.budget?.sampleCount ?? 0);
  const checked = report.steps.find(step => step.name === 'check:0');
  expect(JSON.parse(checked?.stdout ?? '')).toEqual({ cwd: report.executionRoot, sha, intent: 'check', frozen: sha });
  expect(git(report.executionRoot ?? '', 'rev-parse', '--git-common-dir')).toBe('.git');
  expect(f.ref('dev')).toBe(f.initial); expect(f.ref('main')).toBe(f.initial);
  expect(await readFile(unrelated, 'utf8')).toBe('do not change');
});
it('refuses an object configuration override in managed mode', async () => {
  const f = await fixture();
  const report = await run({ cwd: f.cwd, command: 'check', config: f.config });
  expect(report).toMatchObject({ ok: false, error: { code: 'SOURCE_UNSUPPORTED' } });
});
it('stops after a preparation command modifies committed source', async ({ task }) => {
  const f = await fixture('component'); task.meta.fixtureRoot = f.root;
  if (f.config.source.mode !== 'managed-commit') throw new Error('fixture mode');
  await configure(f, { source: { ...f.config.source, prepare: [{ command: 'node', args: ['-e', 'require("node:fs").writeFileSync("source.txt","changed")'] }] } });
  const report = await run({ cwd: f.cwd, command: 'check' });
  task.meta.fixtureCheckout = { ...checkoutPreparation };
  expect(report, JSON.stringify({ error: report.error, lifecycleFailures, backendFailures, members: scopeObservation?.members,
    queries: scopeObservation?.queries, queryFailures: scopeObservation?.queryFailures })).toMatchObject({ ok: false,
    error: { code: 'CANDIDATE_CHANGED' }, processes: { status: 'closed' } });
  expect(f.ref('dev')).toBe(f.initial); expect(f.ref('main')).toBe(f.initial);
});
it('refuses a different pnpm version before frozen installation', async ({ task }) => {
  const f = await fixture('component'); task.meta.fixtureRoot = f.root; const manifest = JSON.parse(await readFile(resolve(f.cwd, 'package.json'), 'utf8')) as Record<string, unknown>;
  await writeFile(resolve(f.cwd, 'package.json'), JSON.stringify({ ...manifest, packageManager: 'pnpm@0.0.1' })); f.commit();
  const report = await run({ cwd: f.cwd, command: 'check' });
  task.meta.fixtureCheckout = { ...checkoutPreparation };
  expect(report).toMatchObject({ ok: false, stage: 'install', error: { code: 'SOURCE_UNSUPPORTED' }, processes: { status: 'closed' } });
  expect(report.timing?.stages.map(stage => stage.stage)).toEqual(['source', 'admission', 'checkout', 'install', 'finalize']);
  expect(report.steps.some(step => step.name === 'install')).toBe(false);
});
