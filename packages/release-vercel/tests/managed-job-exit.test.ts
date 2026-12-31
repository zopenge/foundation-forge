import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { inspectManagedRecovery, readManagedLocation } from '../src/node/managed-recovery.js';
import { acquireManagedCoordinatorLease } from '../src/node/retirement-host.js';
import { runRelease } from '../src/node.js';
import { managedFixture } from './helpers/managed-fixture.js';
import { retirementCessation } from '../src/node/retirement-record.js';
import type { ManagedState } from '../src/node/managed-state-contracts.js';
import type { RetirementRecord } from '../src/node/retirement-contracts.js';
import * as identities from '../src/node/process-identities.js';

// 使用独立协调者及真实 Windows Job。受控项目只允许读取，检查命令永远不会成功。
it.runIf(process.platform === 'win32' && process.arch === 'x64')('requires an exited bound Windows Job owner before retiring a check missing its terminal write', async () => {
  const fixture = await managedFixture(({ config, root }) => ({
    ignorePrebuiltOutput: true,
    config: { ...config, limits: { ...config.limits, commandMs: 60_000 },
      checks: [{ command: 'node', args: ['-e', 'require("node:fs").writeFileSync(process.argv[1],String(process.pid));setTimeout(()=>process.exit(1),45000)', resolve(root, 'active')] }],
      delivery: { mode: 'prebuilt', maxFiles: 100, maxBytes: 1_048_576,
        concurrencyControl: { mode: 'external-serialization', scope: 'fixture-project' },
        admission: [{ command: 'node', args: ['-e', 'process.exit(1)'] }] } },
  }));
  const { cwd, root, sha } = fixture, slot = resolve(cwd, 'state/release-slot');
  const sdk = pathToFileURL(resolve(import.meta.dirname, '../dist/node.js')).href;
  const worker = spawn(process.execPath, ['--input-type=module', '-e', `
    import { runRelease } from ${JSON.stringify(sdk)};
    const result = await runRelease({ command:'publish', cwd:process.cwd(), transport:{
      api:async path => { if(path.startsWith('/v9/projects/'))return {id:'prj_fixture',accountId:'team_fixture',link:null};throw Error('unexpected request'); },
      buildInfo:async()=>{throw Error('unexpected acceptance')}
    }});
    console.error(JSON.stringify([result.stage,result.error]));process.exitCode=1;
  `], { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = once(worker, 'close');
  let diagnostics = '';
  worker.stderr.on('data', data => { diagnostics = (diagnostics + String(data)).slice(-2048); });
  try {
    let check = 0;
    for (const deadline = Date.now() + 110_000; Date.now() < deadline && worker.exitCode === null;) {
      check = Number(await readFile(resolve(root, 'active'), 'utf8').catch(() => ''));
      if (check) break;
      await delay(150);
    }
    expect(check, diagnostics).toBeGreaterThan(0);
    const before = await readFile(resolve(slot, 'state.json'), 'utf8'), state = JSON.parse(before) as ManagedState;
    const lock = await readFile(resolve(slot, 'run.lock'), 'utf8');
    expect(state.coordinator.pid).toBe(worker.pid);
    expect(state.processes.at(-1)).toMatchObject({ name: 'check:0', status: 'identified' });
    const options = { cwd, command: 'retire' as const, runId: state.runId };
    expect(await runRelease(options)).toMatchObject({ ok: false });
    expect(worker.kill()).toBe(true);
    await closed;
    const reader = identities.identityReader(), signal = AbortSignal.timeout(10_000);
    while ((await reader.readIdentity({ pid: check, signal })).status !== 'ABSENT') await delay(100, undefined, { signal });
    expect(await runRelease({ command: 'recover', cwd })).toMatchObject({ ok: false, error: { code: 'PROCESS_STATE_UNKNOWN' } });
    expect(await readFile(resolve(slot, 'run.lock'), 'utf8')).toBe(lock);
    const retired = await runRelease(options);
    expect(retired, JSON.stringify(retired.error)).toMatchObject({ ok: true, processes: { status: 'closed' },
      retirement: { status: 'retired', cessation: 'observed-windows-job-owner-exit', historicalVerification: 'unknown' } });
    const archive = JSON.parse(await readFile(retired.retirement?.archivePath ?? '', 'utf8')) as RetirementRecord;
    expect(archive.snapshot.state).toBe(before);
    expect(archive.snapshot.publish).toBeNull();
    const { paths } = await readManagedLocation(cwd, 'release.config.json');
    const lease = await acquireManagedCoordinatorLease(paths, state.host);
    try {
      const observe = (input: typeof reader) => inspectManagedRecovery(state, paths, undefined, input, lease, archive.snapshot);
      expect(await observe({ readIdentity: async () => { throw Error('unavailable'); } })).toMatchObject({ processes: 'unknown' });
      expect(await observe({ readIdentity: async ({ pid }) => pid === state.coordinator.pid
        ? { status: 'FOUND', identity: state.coordinator } : { status: 'ABSENT' } })).toMatchObject({ processes: 'unknown' });
      expect(await observe({ readIdentity: async ({ pid }) => pid === state.coordinator.pid
        ? { status: 'ABSENT' } : { status: 'FOUND', identity: { pid, startToken: '/Date(9999999999999)/' } } })).toMatchObject({ processes: 'unknown' });
    } finally { await lease.release(); }
    const last = state.processes.at(-1);
    if (!last) throw Error('missing check');
    for (const changed of [
      { ...state, prebuiltResolutions: [] }, { ...state, stage: 'acceptance' as const },
      { ...state, effects: { ...state.effects, deploymentCreate: 'accepted' as const } },
      ...[{ ...last, name: 'check:9' }, { ...last, scope: { scopeId: 'wrong', binding: 'wrong' } },
        { ...last, identity: state.coordinator }, { ...last, status: 'spawned' as const }].map(command =>
        ({ ...state, processes: [...state.processes.slice(0, -1), command] })),
    ]) expect(retirementCessation(changed, { ...archive.snapshot, state: JSON.stringify(changed) })).toBeUndefined();
    for (const change of [{ anchor: '{}' }, { lock: '{}' }, { publish: '{}' }, { owner: '{}' }])
      expect(retirementCessation(state, { ...archive.snapshot, ...change })).toBeUndefined();
    const recovered = await runRelease({ command: 'recover', cwd });
    expect(recovered, JSON.stringify(recovered.error)).toMatchObject({ ok: true, candidateSha: sha, runId: state.runId,
      processes: { status: 'closed' }, recovery: { reportExists: false, observation: { owner: 'inactive', processes: 'closed' } } });
    expect(await readFile(resolve(slot, 'state.json'), 'utf8')).toBe(before);
    await expect(readFile(resolve(slot, 'latest-publish.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(resolve(slot, 'run.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    if (worker.exitCode === null && !worker.killed) worker.kill();
    await closed; await fixture.dispose();
  }
}, 180_000);
