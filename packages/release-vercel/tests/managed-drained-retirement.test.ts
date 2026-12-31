import './helpers/publication-input.js';
import { fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ProcessControlError, processControlErrorCodes, type ProcessIdentityReader } from '@openge/forge-process-control';
import type { ReleaseConfig } from '../src/contracts.js';
import { runRelease } from '../src/node.js';
import { Execution } from '../src/node/execution.js';
import { openManagedSlot } from '../src/node/managed-paths.js';
import { retirementCessation } from '../src/node/retirement-record.js';
import { inspectManagedRecovery, readManagedLocation } from '../src/node/managed-recovery.js';
import { acquireManagedCoordinatorLease } from '../src/node/retirement-host.js';
import * as identityBoundary from '../src/node/process-identities.js';
import type { ManagedCommand, ManagedReceipt, ManagedState } from '../src/node/managed-state-contracts.js';
import type { RetirementRecord } from '../src/node/retirement-contracts.js';

// 在隔离的测试快照中复用真实 Windows Job、锁、主机及命令绑定。磁盘不足只作为
// 内存中的组件输入，避免为回归耗尽真实卷；磁盘上的失败和归档均不写回。
function checkBudgetInterruption(original: ManagedState, { snapshot }: RetirementRecord) {
  const last = original.processes.at(-1), closure = last?.closure, scope = closure?.ownedScope;
  if (!last || !closure || scope?.status !== 'unknown' || !snapshot.publish) throw new Error('native closure missing');
  const failed = JSON.parse(snapshot.publish) as ManagedReceipt;
  const freeBytes = 1024, bytes = 2048;
  const stopped: ManagedCommand = { ...last, name: 'prepare:0',
    closure: { ...closure, requestedTermination: 'abort', exitCode: null, ownedScope: { ...scope, reason: 'terminated' } } };
  const state: ManagedState = { ...original, stage: 'prepare', processes: [...original.processes.slice(0, -1), stopped] };
  const details = { bytes, freeBytes, step: stopped.name, commandExitCode: null, commandTermination: 'abort',
    commandObservedAt: closure.observedAt };
  const report = { ...failed.report, stage: 'prepare', error: { code: 'BUDGET_EXCEEDED', details },
    budget: { ...failed.report.budget, observationsComplete: true, minObservedFreeBytes: freeBytes, maxObservedBytes: bytes } };
  const inspect = (current = state, result: unknown = report, evidence = snapshot) => retirementCessation(current, { ...evidence,
    state: JSON.stringify(current), publish: JSON.stringify({ ...failed, report: result }) });
  expect(inspect()).toBe('recorded-empty-drained-scope');
  const stop = stopped.closure;
  if (!stop) throw new Error('stop missing');
  for (const command of [
    { ...stopped, name: 'prepare:99' },
    { ...stopped, closure: { ...stop, requestedTermination: 'timeout' as const } },
    { ...stopped, closure: { ...stop, exitCode: 0 } },
    { ...stopped, closure: { ...stop, ownedScope: { ...scope, reason: 'terminated' as const, empty: false } } },
    { ...stopped, closure: { ...stop, ownedScope: { ...scope, binding: 'unbound' } } },
  ]) expect(inspect({ ...state, processes: [...state.processes.slice(0, -1), command] })).toBeUndefined();
  for (const change of [{ step: 'prepare:9' }, { commandObservedAt: '' }, { commandExitCode: 1 },
    { commandTermination: 'timeout' }, { freeBytes: 2 ** 40 }]) {
    expect(inspect(state, { ...report, error: { ...report.error, details: { ...details, ...change } } })).toBeUndefined();
  }
  expect(inspect(state, { ...report, budget: { ...report.budget, observationsComplete: false } })).toBeUndefined();
  expect(inspect(state, { ...report, error: { ...report.error, code: 'BUDGET_UNKNOWN' } })).toBeUndefined();
  expect(inspect(state, report, { ...snapshot, lock: '{}' })).toBeUndefined();
  expect(inspect({ ...state, effects: { ...state.effects, deploymentCreate: 'accepted' } })).toBeUndefined();
}

it.runIf(process.platform === 'win32' && process.arch === 'x64')('retires a failed real Windows check after native cleanup proved the Job empty', async () => {
  const value = await fixtureWithComponentQueries();
  const configPath = resolve(value.cwd, 'release.config.json'), marker = resolve(value.root, 'descendant-writes.txt');
  const config = JSON.parse(await readFile(configPath, 'utf8')) as ReleaseConfig;
  const writer = 'setInterval(()=>require("node:fs").appendFileSync(process.argv[1],"x"),100)';
  const parent = `const fs=require('node:fs');const path=process.argv[1];const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(writer)},path],{stdio:'ignore',detached:true,windowsHide:true});child.unref();setInterval(()=>{if(fs.existsSync(path))process.exit(1)},100)`;
  await writeFile(configPath, JSON.stringify({ ...config, checks: [...config.checks, { command: 'node', args: ['-e', parent, marker] }] }));
  const sha = value.commit();
  const failed = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
  expect(failed, JSON.stringify(failed.error)).toMatchObject({ ok: false, candidateSha: sha, stage: 'checks', processes: { status: 'unknown' },
    error: { code: 'PROCESS_STATE_UNKNOWN', details: { reason: 'CLOSURE_UNPROVEN', step: 'check:1', exitCode: 1,
      termination: 'termination-failure', scopeReason: 'descendants-remained', empty: true, identified: true } } });
  expect(failed.runId).toBeDefined();
  if (!failed.runId) throw new Error('failed run receipt required');
  const slot = resolve(value.cwd, 'state/release-slot');
  const statePath = resolve(slot, 'state.json'), receiptPath = resolve(slot, 'latest-publish.json'), lockPath = resolve(slot, 'run.lock');
  const state = await readFile(statePath, 'utf8'), receipt = await readFile(receiptPath, 'utf8'), lock = await readFile(lockPath, 'utf8');
  expect((await readFile(marker)).length).toBeGreaterThan(0);
  await expect(value.creates()).rejects.toMatchObject({ code: 'ENOENT' });
  const recovery = await runRelease({ command: 'recover', cwd: value.cwd });
  expect(recovery).toMatchObject({ ok: false, error: { code: 'PROCESS_STATE_UNKNOWN', details: { reason: 'CLOSURE_UNPROVEN' } } });
  const retired = await runRelease({ command: 'retire', cwd: value.cwd, runId: failed.runId });
  expect(retired, JSON.stringify(retired.error)).toMatchObject({ ok: true, runId: failed.runId, processes: { status: 'closed' },
    retirement: { status: 'retired', historicalVerification: 'unknown', cessation: 'recorded-empty-drained-scope' } });
  expect(await readFile(statePath, 'utf8')).toBe(state);
  expect(await readFile(receiptPath, 'utf8')).toBe(receipt);
  const archive = JSON.parse(await readFile(resolve(slot, 'retired', `${failed.runId}.json`), 'utf8')) as RetirementRecord;
  expect(archive).toMatchObject({ snapshot: { state, publish: receipt, lock }, final: { observation: { owner: 'inactive', processes: 'closed' } } });
  const original = JSON.parse(state) as ManagedState;
  checkBudgetInterruption(original, archive);
  expect(retirementCessation(original, { ...archive.snapshot, publish: null })).toBeUndefined();
  const first = original.processes[0], last = original.processes.at(-1), closure = last?.closure, scope = closure?.ownedScope;
  if (!first || !last?.identity || !closure || scope?.status !== 'unknown') throw new Error('original native closure required');
  const replaceLast = (command: ManagedCommand): ManagedState => ({ ...original, processes: [...original.processes.slice(0, -1), command] });
  const tamperedStates: ManagedState[] = [
    { ...original, effects: { ...original.effects, releasePush: 'pushed' } },
    { ...original, processes: [{ ...first, status: 'unknown' }, ...original.processes.slice(1)] },
    replaceLast({ ...last, closure: { ...closure, exitCode: 0 } }),
    replaceLast({ ...last, closure: { ...closure, ownedScope: { ...scope, reason: 'provider-failed' } } }),
    replaceLast({ ...last, closure: { ...closure, ownedScope: { ...scope, empty: false } } }),
    replaceLast({ ...last, closure: { ...closure, ownedScope: { ...scope, binding: `${scope.binding}-other` } } }),
    replaceLast({ ...last, identity: { ...last.identity, startToken: 'different-instance' } }),
  ];
  for (const tampered of tamperedStates) {
    expect(retirementCessation(tampered, { ...archive.snapshot, state: JSON.stringify(tampered) })).toBeUndefined();
  }
  await expect(readFile(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  const recovered = await runRelease({ command: 'recover', cwd: value.cwd });
  expect(recovered, JSON.stringify(recovered.error)).toMatchObject({ command: 'recover', ok: true, runId: failed.runId,
    sourceRoot: failed.sourceRoot, candidateSha: sha, configSha256: failed.configSha256, effects: failed.effects,
    processes: { status: 'closed' }, recovery: { reportExists: true, observation: { owner: 'inactive', processes: 'closed' } } });
  expect(await readFile(statePath, 'utf8')).toBe(state);
  expect(await readFile(receiptPath, 'utf8')).toBe(receipt);
  const identity = last.identity;
  const ticks = /^\/Date\((\d+)\)\/$/u.exec(identity.startToken)?.[1];
  if (!ticks) throw new Error('missing native Windows process creation time');
  const newer = { ProcessId: identity.pid, CreationDate: '/Date(' + (Number(ticks) + 1000) + ')/' };
  const nativeAccessDenied = (nativeCode: number): ProcessIdentityReader => ({
    readIdentity: async request => {
      if (request.pid !== identity.pid) return { status: 'ABSENT' };
      throw new ProcessControlError(processControlErrorCodes.commandFailed, { backend: 'windows-native', stage: 'OPEN_PROCESS', nativeCode });
    },
  });
  const query = vi.spyOn(identityBoundary, 'queryWindowsCimIdentity').mockResolvedValue([newer]);
  const location = await readManagedLocation(value.cwd, 'release.config.json');
  const nativeLease = await acquireManagedCoordinatorLease(location.paths, original.host);
  try {
    const inspect = (reader: ProcessIdentityReader, snapshot?: RetirementRecord['snapshot']) =>
      inspectManagedRecovery(original, location.paths, undefined, reader, nativeLease, snapshot);
    await expect(inspect(nativeAccessDenied(5), archive.snapshot)).resolves.toMatchObject({ owner: 'inactive', processes: 'closed' });
    expect(query).toHaveBeenCalledExactlyOnceWith(identity.pid, expect.any(AbortSignal));
    for (const evidence of [[], newer, [{ ...newer, CreationDate: identity.startToken }], [{ ...newer, ProcessId: identity.pid + 1 }],
      [{ ...newer, CreationDate: 'unavailable' }], [{ ...newer, CreationDate: '/Date(' + (Number(ticks) - 1) + ')/' }],
      [newer, newer], [newer, {}]]) {
      query.mockResolvedValueOnce(evidence);
      await expect(inspect(nativeAccessDenied(5), archive.snapshot)).resolves.toMatchObject({ processes: 'unknown' });
    }
    query.mockRejectedValueOnce(new Error('identity unavailable'));
    await expect(inspect(nativeAccessDenied(5), archive.snapshot)).resolves.toMatchObject({ processes: 'unknown' });
    query.mockClear();
    await expect(inspect(nativeAccessDenied(87), archive.snapshot)).resolves.toMatchObject({ processes: 'unknown' });
    await expect(inspect(nativeAccessDenied(5))).resolves.toMatchObject({ processes: 'unknown' });
    await expect(inspect(nativeAccessDenied(5), { ...archive.snapshot, publish: null })).resolves.toMatchObject({ processes: 'unknown' });
    await expect(inspect(nativeAccessDenied(5), { ...archive.snapshot, state: '{}' })).resolves.toMatchObject({ processes: 'unknown' });
    await expect(inspect({ readIdentity: async () => ({ status: 'FOUND', identity }) }, archive.snapshot))
      .resolves.toMatchObject({ processes: 'running' });
    expect(query).not.toHaveBeenCalled();
  } finally {
    await nativeLease.release();
    query.mockRestore();
  }
  expect(await readFile(statePath, 'utf8')).toBe(state);
  expect(await readFile(receiptPath, 'utf8')).toBe(receipt);
  const next = await openManagedSlot(original.source, new Execution(value.cwd, original.source.config, undefined, []));
  try { expect(next.slotId).toBe(failed.slotId); expect(next.runId).not.toBe(failed.runId); }
  finally { await next.lock.release(); }
}, 120_000);
