import { execFile } from 'node:child_process';
import { readFile, rmdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { managedFixture } from './helpers/managed-fixture.js';
import { Execution } from '../src/node/execution.js';
import { managedRuns } from './helpers/managed-runs.js';
import type { ManagedSession } from '../src/node/managed-session-contracts.js';
import { ReleaseError } from '../src/node/errors.js';
import { commandComponentSession, protocolComponentSlot, publicationComponentSession } from './helpers/component-session.js';
import { installReadQueryComponentExecution } from './helpers/component-command-runtime.mjs';

const component = vi.hoisted(() => ({ recoveryOnly: false }));
// 协调器退出与停止凭证由真实 worker 生成；入口归档在新 checkout 开始前已完成。
// postinstall 失败/恢复仍实际执行 pnpm 和受管应用进程，不能以伪造回执代替。
// 当前进程 session 使用真实路径/原始锁/存储的协议守卫；独立 worker、恢复入口及初始准入保持原样。
vi.mock('../src/node/managed-process.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/node/managed-process.js')>();
  return { ...actual, createManagedSession: async (...args: Parameters<typeof actual.createManagedSession>) =>
    publicationComponentSession(await actual.createManagedSession(protocolComponentSlot(args[0]), args[1], args[2])) };
});
vi.mock('../src/node/managed-checkout.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/node/managed-checkout.js')>();
  return { ...actual, prepareCheckout: async (session: ManagedSession) => {
    if (component.recoveryOnly) throw new ReleaseError('COMMAND_FAILED', { reason: 'FIXTURE_RECOVERY_BOUNDARY' });
    await actual.prepareCheckout(commandComponentSession(session));
  } };
});

const fixtures: Awaited<ReturnType<typeof managedFixture>>[] = [];
const runs = managedRuns();
let restoreQueries: (() => void) | undefined;
beforeEach(() => { component.recoveryOnly = false; });
afterEach(async () => {
  await runs.close();
  restoreQueries?.(); restoreQueries = undefined;
  for (const f of fixtures.splice(0)) await f.dispose();
});
const fixture = async () => {
  const f = await managedFixture(); fixtures.push(f);
  restoreQueries = installReadQueryComponentExecution(Execution, {
    fixtureManagementRoot: f.cwd, managementOnly: true, reuseSourceIdentity: true,
  });
  return f;
};

it.each(['closed', 'cancelled'])('the normal entry archives a durably %s run after its coordinator exits, before a new checkout', { timeout: 240_000 }, async mode => {
  component.recoveryOnly = true;
  const f = await fixture(), slot = resolve(f.cwd, 'state/release-slot');
  const worker = resolve(import.meta.dirname, 'helpers/closed-managed-worker.mjs');
  await promisify(execFile)(process.execPath, [worker, f.cwd, mode], { windowsHide: true, timeout: 120_000 });
  const before = await readFile(resolve(slot, 'state.json'), 'utf8'), previous = JSON.parse(before);
  expect(previous.processes[0]).toMatchObject(mode === 'closed'
    ? { status: 'closed', closure: { ownedScope: { status: 'closed', reason: 'normal', empty: true } } }
    : { status: 'stopped', closure: { requestedTermination: 'abort', ownedScope: { reason: 'terminated', empty: true } } });
  // helper 只用空目录运行测试 argv。公开入口须在创建下一份 checkout 前归档旧 run。
  await rmdir(resolve(slot, 'checkout'));
  const report = await runs.run({ cwd: f.cwd, command: 'check' });
  expect(report, JSON.stringify(report.error)).toMatchObject({ ok: false, slotId: previous.slotId, stage: 'admission',
    error: { code: 'COMMAND_FAILED', details: { reason: 'FIXTURE_RECOVERY_BOUNDARY' } }, processes: { status: 'closed' } });
  expect(report.runId).not.toBe(previous.runId);
  const history = JSON.parse(await readFile(resolve(slot, 'history', `${previous.runId}.json`), 'utf8'));
  expect(history.snapshot.state).toBe(before); expect(history.stopped.processes[0].status).toBe(previous.processes[0].status);
  await expect(readFile(resolve(slot, 'run.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(f.ref('dev')).toBe(f.initial); expect(f.ref('main')).toBe(f.initial);
});

it('retries a real failed pnpm lifecycle install in the same slot while retaining its failed receipt', { timeout: 360_000 }, async () => {
  const f = await fixture(), manifest = JSON.parse(await readFile(resolve(f.cwd, 'package.json'), 'utf8'));
  const script = 'const fs=require("node:fs");fs.mkdirSync("node_modules",{recursive:true});const p="node_modules/install-attempt";if(!fs.existsSync(p)){fs.writeFileSync(p,"failed once");process.exit(23)}';
  manifest.scripts = { postinstall: `node -e ${JSON.stringify(script)}` };
  await writeFile(resolve(f.cwd, 'package.json'), JSON.stringify(manifest)); f.commit();
  const failed = await runs.run({ cwd: f.cwd, command: 'check' });
  expect(failed, JSON.stringify(failed.error)).toMatchObject({ ok: false, stage: 'install', error: { code: 'COMMAND_FAILED' }, processes: { status: 'closed' } });
  expect(failed.steps.find(step => step.name === 'install')).toMatchObject({ ok: false });
  const resumed = await runs.run({ cwd: f.cwd, command: 'check' });
  expect(resumed, JSON.stringify(resumed.error)).toMatchObject({ ok: true, slotId: failed.slotId, executionRoot: failed.executionRoot });
  expect(resumed.steps.find(step => step.name === 'install')).toMatchObject({ ok: true, exitCode: 0 });
  const history = JSON.parse(await readFile(resolve(f.cwd, 'state/release-slot/history', `${failed.runId}.json`), 'utf8'));
  expect(JSON.parse(history.snapshot.check).report).toMatchObject({ ok: false, error: { code: 'COMMAND_FAILED' } });
  expect(await readFile(resolve(resumed.executionRoot ?? '', 'node_modules/install-attempt'), 'utf8')).toBe('failed once');
});
