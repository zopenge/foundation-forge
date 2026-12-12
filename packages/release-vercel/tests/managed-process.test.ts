import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createManagedSession } from '../src/node/managed-process.js';
import { managedSessionFixture as managedFixture } from './helpers/managed-session-fixture.js';
import { currentCoordinator, identityReader } from '../src/node/process-identities.js';
import { closeFixtureIdentity } from './helpers/close-fixture-process.js';
import type { ManagedSession } from '../src/node/managed-session-contracts.js';
import { inspectManagedRecovery } from '../src/node/managed-recovery.js';
import { ReleaseError } from '../src/node/errors.js';
import { withManagedTiming } from '../src/node/managed-timing.js';

const fixtures: Awaited<ReturnType<typeof managedFixture>>[] = [];
const sessions: ManagedSession[] = [];
async function closeFastFixtureChild(marker: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      const pid = Number(await readFile(marker, 'utf8')), current = await identityReader().readIdentity({ pid, signal: AbortSignal.timeout(10_000) });
      if (current.status === 'FOUND') await closeFixtureIdentity(current.identity, { signal: AbortSignal.timeout(10_000) });
      return;
    } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; await new Promise(accept => setTimeout(accept, 100)); }
  }
}
it('cancels coordinator identity acquisition before doing native process work', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(currentCoordinator(controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
});
afterEach(async () => {
  for (const session of sessions.splice(0)) for (const command of session.state.processes) {
    for (const identity of [...command.descendants, ...(command.identity ? [command.identity] : [])]) {
      const observed = await identityReader().readIdentity({ pid: identity.pid });
      if (observed.status === 'FOUND' && observed.identity.startToken === identity.startToken) await closeFixtureIdentity(identity);
    }
  }
  for (const f of fixtures.splice(0)) await f.dispose();
});
const fixture = async () => {
  const f = await managedFixture(); fixtures.push(f);
  const slot = f.slot;
  await mkdir(slot.paths.checkoutRoot);
  const session = await createManagedSession(slot, 'check'); sessions.push(session);
  return { ...f, slot, session };
};
it('journals identity before a short real command runs and proves foreground closure', async () => {
  const f = await fixture();
  const output = await f.session.execution.run('short-command', { command: 'node', args: ['-e', 'const c=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).processes[0];if(c.status!=="identified"||!c.scope||!c.identity)process.exit(55);process.stdout.write("done")', f.slot.paths.statePath] }, 'CHECK_FAILED').catch((error: unknown) => {
    // 仅在原用例失败时保留结构化分类；普通报告只有堆栈，无法区分启动与日志失败。
    try {
      if (error instanceof ReleaseError) process.stderr.write(`MANAGED_SHORT_COMMAND_FAILURE ${JSON.stringify({ code: error.code, details: error.details })}\n`);
    } catch { /* 诊断输出失败也不能覆盖原首错。 */ }
    throw error;
  });
  expect(output).toBe('done'); await f.session.assertClosed();
  const state = await f.slot.store.read();
  expect(state?.processes).toHaveLength(1); expect(state?.processes[0]).toMatchObject({ status: 'closed', observationComplete: true });
  expect(state?.processes[0]?.identity?.startToken).toBeTruthy();
  expect(f.session.budget.summary().sampleCount).toBeGreaterThanOrEqual(2);
  await f.slot.lock.release();
});
it.skipIf(process.platform !== 'linux')('shares Linux intent, identified and stopped journal scans with their admissions', async () => {
  const f = await fixture(), startingSamples = f.session.budget.summary().sampleCount;
  const timing = await withManagedTiming(async timeline => {
    await f.session.execution.run('shared-journal', { command: 'node', args: ['-e',
      'const c=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).processes[0];if(c.status!=="identified"||!c.scope||!c.identity)process.exit(55)',
      f.slot.paths.statePath] }, 'CHECK_FAILED');
    await f.session.assertClosed();
    return timeline.snapshot();
  });
  expect(timing.journal.observations).toBe(4);
  // 唯一独立日志扫描属于 spawned；监控期间额外采样同时计入两种计数。
  expect(timing.disk.observations - (f.session.budget.summary().sampleCount - startingSamples)).toBe(1);
  expect((await f.slot.store.read())?.processes[0]).toMatchObject({ status: 'closed', observationComplete: true });
  await f.slot.lock.release();
});
it('protects operation metadata from inherited environment values', async () => {
  const inherited = process.env.FORGE_RELEASE_COMMAND; process.env.FORGE_RELEASE_COMMAND = 'publish';
  try {
    const f = await fixture();
    const output = await f.session.execution.run('metadata', { command: 'node', args: ['-e', 'process.stdout.write(JSON.stringify([process.env.FORGE_RELEASE_COMMAND,process.env.FORGE_RELEASE_SHA]))'] }, 'CHECK_FAILED');
    expect(JSON.parse(output)).toEqual(['check', f.sha]); await f.session.assertClosed(); await f.slot.lock.release();
  } finally { if (inherited === undefined) delete process.env.FORGE_RELEASE_COMMAND; else process.env.FORGE_RELEASE_COMMAND = inherited; }
});
it('does not execute a job when its lock was replaced before launch', async () => {
  const f = await fixture(); const marker = resolve(f.slot.paths.slotRoot, 'should-not-exist');
  await writeFile(f.slot.paths.lockPath, 'replacement');
  await expect(f.session.execution.run('blocked', { command: 'node', args: ['-e', 'require("node:fs").writeFileSync(process.argv[1],"bad")', marker] }, 'CHECK_FAILED')).rejects.toMatchObject({ code: 'LOCK_OWNERSHIP' });
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each(['journal-failure', 'lock-replaced'])('never authorizes the real job after scope-ready with %s', async mode => {
  const f = await fixture(), marker = resolve(f.slot.paths.slotRoot, 'forbidden-after-ready');
  const write = f.slot.store.writeState.bind(f.slot.store);
  vi.spyOn(f.slot.store, 'writeState').mockImplementation(async (state, beforeCommit, measure) => {
    if (state.processes.some(command => command.status === 'identified')) {
      if (mode === 'journal-failure') throw Error('fixture journal unavailable');
      await write(state, beforeCommit, measure); await writeFile(f.slot.paths.lockPath, 'replacement'); return;
    }
    await write(state, beforeCommit, measure);
  });
  await expect(f.session.execution.run('never-authorized', { command: 'node', args: ['-e', 'require("node:fs").writeFileSync(process.argv[1],"bad")', marker] }, 'CHECK_FAILED')).rejects.toThrow();
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  if (mode === 'journal-failure') {
    expect(f.session.state.processes[0]?.status).toBe('stopped');
    expect(JSON.parse(await readFile(resolve(f.slot.paths.slotRoot, 'terminal.json'), 'utf8'))).toMatchObject({ command: {
      observationComplete: true, closure: { requestedTermination: 'abort', ownedScope: { reason: 'terminated', empty: true } },
    } });
  } else expect(f.session.state.processes[0]?.status).toBe('unknown');
});
it.each(['EBUSY', 'EPERM', 'SECRETCODE'])('preserves only known lifecycle failure codes without exposing messages: %s', async code => {
  const f = await fixture(), write = f.slot.store.writeState.bind(f.slot.store);
  const writes: Array<{ statuses: readonly string[]; injected: boolean; causeCode?: string }> = [];
  vi.spyOn(f.slot.store, 'writeState').mockImplementation(async (state, beforeCommit, measure) => {
    const call: (typeof writes)[number] = { statuses: state.processes.map(command => command.status), injected: false };
    writes.push(call);
    if (state.processes.some(command => command.status === 'closed')) {
      call.injected = true;
      throw Object.assign(new Error('token=fixture-private'), { code,
        ...(code === 'EPERM' ? { syscall: 'rename', path: f.slot.paths.statePath } : {}) });
    }
    try { await write(state, beforeCommit, measure); }
    catch (error) {
      if (error instanceof Error && 'code' in error && typeof error.code === 'string') call.causeCode = error.code;
      throw error;
    }
  });
  const observed = await f.session.execution.run('journal-code', { command: 'node', args: ['-e', 'process.stdout.write("done")'] }, 'CHECK_FAILED')
    .then(value => ({ value }), (error: unknown) => ({ error }));
  expect(observed, JSON.stringify({ observed, writes, commands: f.session.state.processes })).toMatchObject({ error: { code: 'PROCESS_STATE_UNKNOWN', details: { reason: 'PROCESS_LIFECYCLE_FAILED',
    ...(['EBUSY', 'EPERM'].includes(code) ? { causeCode: code } : {}),
    ...(code === 'EPERM' ? { causePhase: 'closed-state', causeSyscall: 'rename', causeFile: 'state.json' } : {}) } } });
  expect(JSON.stringify(observed)).not.toContain('fixture-private');
  expect(JSON.stringify(observed)).not.toContain(f.root);
  if (code === 'SECRETCODE') expect(JSON.stringify(observed)).not.toContain(code);
  expect(f.session.state.processes[0]?.status).toBe('closed');
  const terminal = await readFile(resolve(f.slot.paths.slotRoot, 'terminal.json'), 'utf8');
  expect(JSON.parse(terminal)).toMatchObject({ command: { status: 'closed', closure: { ownedScope: { status: 'closed', empty: true } } } });
  expect(terminal).not.toContain('fixture-private');
});
it('keeps the queued first failure when a retained atomic file blocks later journal writes', async () => {
  const f = await fixture(), write = f.slot.store.writeState.bind(f.slot.store);
  let failed = false;
  vi.spyOn(f.slot.store, 'writeState').mockImplementation(async (state, beforeCommit, measure) => {
    if (!failed && state.processes.some(command => command.status === 'identified')) {
      failed = true;
      await writeFile(resolve(f.slot.paths.slotRoot, '.state.json.next'), 'retained first failure');
      throw Object.assign(new Error('private first failure'), { code: 'EBUSY' });
    }
    await write(state, beforeCommit, measure);
  });
  const marker = resolve(f.slot.paths.slotRoot, 'must-not-run');
  await expect(f.session.execution.run('first-failure', { command: 'node', args: ['-e', 'require("node:fs").writeFileSync(process.argv[1],"bad")', marker] }, 'CHECK_FAILED'))
    .rejects.toMatchObject({ code: 'PROCESS_STATE_UNKNOWN', details: { reason: 'JOURNAL_FAILED', causeCode: 'EBUSY' } });
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(resolve(f.slot.paths.slotRoot, '.state.json.next'), 'utf8')).toBe('retained first failure');
});
it('does not treat an exited parent as proof that its writer child closed', async () => {
  const f = await fixture(), path = resolve(f.slot.paths.slotRoot, 'child-writes');
  const writer = 'setInterval(()=>require("node:fs").appendFileSync(process.argv[1],"x"),100)';
  const parent = `const fs=require("node:fs");const path=process.argv[1];const child=require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(writer)},path],{stdio:"ignore",detached:true,windowsHide:true});child.unref();const ready=setInterval(()=>{if(fs.existsSync(path))clearInterval(ready)},25)`;
  const result = await f.session.execution.run('parent-child', { command: 'node', args: ['-e', parent, path] }, 'CHECK_FAILED').then(value => ({ value }), (error: unknown) => ({ error }));
  expect(result, JSON.stringify(f.session.state.processes)).toMatchObject({ error: { code: 'PROCESS_STATE_UNKNOWN' } });
  expect(f.session.state.processes[0]?.closure?.ownedScope).toMatchObject({ status: 'unknown', reason: 'descendants-remained', empty: true });
  const size = (await readFile(path)).length; await new Promise(accept => setTimeout(accept, 300));
  expect((await readFile(path)).length).toBe(size);
  await expect(f.session.assertClosed()).rejects.toMatchObject({ code: 'PROCESS_STATE_UNKNOWN' });
  expect(await readFile(f.slot.paths.lockPath, 'utf8')).toContain(f.slot.runId);
});
it('keeps cancellation failed while distinguishing safe stopping from normal closure', async () => {
  const f = await fixture(), path = resolve(f.slot.paths.slotRoot, 'cancel-writes');
  const controller = new AbortController();
  const pending = f.session.execution.run('cancelled', { command: 'node', args: ['-e', 'setInterval(()=>require("node:fs").appendFileSync(process.argv[1],"x"),100)', path] }, 'CHECK_FAILED', undefined, controller.signal);
  // 立即接住提前失败；等待写入期间不留下尚未await的拒绝断言。
  const outcome = pending.then(value => ({ value }), (error: unknown) => ({ error }));
  try { for (let i = 0; i < 60; i++) { try { await readFile(path); break; } catch { await new Promise(accept => setTimeout(accept, 100)); } } }
  finally { controller.abort(); }
  const observed = await outcome;
  expect(observed, JSON.stringify({ observed, commands: f.session.state.processes })).toMatchObject({ error: { code: 'CANCELLED' } });
  const size = (await readFile(path)).length;
  await new Promise(accept => setTimeout(accept, 250)); expect((await readFile(path)).length).toBe(size);
  expect(f.session.state.processes[0]?.status).toBe('stopped');
  await expect(f.session.assertClosed()).rejects.toMatchObject({ code: 'PROCESS_STATE_UNKNOWN' });
  await expect(f.session.assertStopped()).resolves.toBeUndefined();
});
it('fails closed when a recorded running identity changes', async () => {
  const f = await fixture(), path = resolve(f.slot.paths.slotRoot, 'identity-started');
  const release = resolve(f.slot.paths.slotRoot, 'identity-release'), controller = new AbortController();
  const pending = f.session.execution.run('identity-change', { command: 'node', args: ['-e',
    'const fs=require("node:fs");fs.writeFileSync(process.argv[1],"started");const ready=setInterval(()=>{if(fs.existsSync(process.argv[2]))clearInterval(ready)},25)',
    path, release] }, 'CHECK_FAILED', undefined, controller.signal);
  const result = pending.then(value => ({ value }), (error: unknown) => ({ error }));
  try {
    await expect.poll(() => readFile(path, 'utf8'), { timeout: 6000 }).toBe('started');
    const command = f.session.state.processes[0];
    if (!command?.identity) throw new Error('fixture did not acquire identity');
    command.identity = { ...command.identity, startToken: 'changed-recorded-identity' };
    await writeFile(release, 'exit');
    const observed = await result;
    expect(observed, JSON.stringify(observed)).toMatchObject({ error: { code: 'PROCESS_STATE_UNKNOWN' } });
  } finally { controller.abort(); await result; }
});
it('reuses a completed command closure witness while still observing the current owner', async () => {
  const f = await fixture();
  await f.session.execution.run('closed-proof', { command: 'node', args: ['-e', 'process.stdout.write("closed")'] }, 'CHECK_FAILED');
  let reads = 0; const native = identityReader();
  const observed = await inspectManagedRecovery(f.session.state, f.slot.paths, undefined, { readIdentity: async request => {
    reads++;
    if (request.pid !== f.session.state.coordinator.pid) throw new Error('completed process witness was probed again');
    return native.readIdentity(request);
  } });
  expect(observed).toMatchObject({ owner: 'active', processes: 'closed' }); expect(reads).toBe(1); await f.slot.lock.release();
});
it('does not claim closure for a detached writer whose parent exits immediately', async () => {
  const f = await fixture(), marker = resolve(f.slot.paths.slotRoot, 'fast-child-pid'), output = resolve(f.slot.paths.slotRoot, 'fast-child-writes');
  const writer = 'const fs=require("node:fs");fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>fs.appendFileSync(process.argv[2],"x"),50)';
  const parent = `const child=require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(writer)},process.argv[1],process.argv[2]],{stdio:"ignore",detached:true,windowsHide:true});child.unref();`;
  try {
    const result = await f.session.execution.run('fast-detached-child', { command: 'node', args: ['-e', parent, marker, output] }, 'CHECK_FAILED').then(value => ({ value }), (error: unknown) => ({ error }));
    expect(result).toMatchObject({ error: { code: 'PROCESS_STATE_UNKNOWN' } });
    await expect(f.session.assertClosed()).rejects.toMatchObject({ code: 'PROCESS_STATE_UNKNOWN' });
    expect(await readFile(f.slot.paths.lockPath, 'utf8')).toContain(f.slot.runId);
  } finally { await closeFastFixtureChild(marker); }
});
