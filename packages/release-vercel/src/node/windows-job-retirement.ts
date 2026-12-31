import { execFile } from 'node:child_process';
import { resolve, win32 } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { record } from './errors.js';
import { hasVerifiedManagedClosure } from './managed-closure.js';
import { metadataDigest } from './managed-metadata.js';
import { sameIdentity } from './managed-io.js';
import type { ManagedState } from './managed-state-contracts.js';
import type { RetirementSnapshot } from './retirement-contracts.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const created = (token: string) => Number(/^\/Date\((\d{13})\)\/$/u.exec(token)?.[1]);

// 只有 scope-ready 才会写入 identified。此时原生后端已把根绑定到协调者独占的匿名
// Job，并读回 KILL_ON_JOB_CLOSE 和禁用 breakaway。前一条回执只核对归属，不证明本次关闭。
export function hasBoundWindowsCheck(state: ManagedState, snapshot: RetirementSnapshot): boolean {
  const { source, coordinator } = state, previous = state.processes.at(-2), last = state.processes.at(-1);
  const prefix = `${state.runId}:${last?.id ?? ''}:`;
  if (state.host.platform !== 'win32' || state.coordinatorLease !== 'native-directory'
    || state.command !== 'publish' || state.status !== 'running' || state.stage !== 'checks'
    || source.config.source.mode !== 'managed-commit' || source.config.delivery?.mode !== 'prebuilt'
    || source.config.delivery.concurrencyControl.mode !== 'external-serialization'
    || state.pendingPush || state.prebuilt || state.prebuiltResolutions || state.completion || state.completionInput
    || !state.checkoutIdentity || snapshot.publish !== null || snapshot.check !== null || !snapshot.terminal
    || !isDeepStrictEqual(state.effects, { developmentPush: 'not-attempted', releasePush: 'not-attempted' })
    || !previous || previous.kind !== 'checkout-observation' || previous.name !== 'checkout-frozen'
    || !state.processes.slice(0, -1).every(hasVerifiedManagedClosure)
    || !last || last.name !== 'check:0' || !source.config.checks.length || last.kind !== undefined
    || last.status !== 'identified' || last.observationComplete || last.terminalSha256 || last.closure || last.notStarted
    || !last.identity || last.identity.pid !== last.pid || last.pid === coordinator.pid || last.descendants.length
    || !(created(last.identity.startToken) > created(coordinator.startToken)) || !last.scope
    || !uuid.test(last.scope.scopeId) || !uuid.test(last.id) || !uuid.test(state.runId)
    || !last.scope.binding.startsWith(prefix) || !uuid.test(last.scope.binding.slice(prefix.length))
    || state.processes.slice(0, -1).some(command => command.id === last.id || command.scope?.scopeId === last.scope?.scopeId)) return false;
  try {
    const anchor = record(JSON.parse(snapshot.anchor)), owner = record(JSON.parse(snapshot.owner)), lock = record(JSON.parse(snapshot.lock));
    const terminal = record(JSON.parse(snapshot.terminal.text)), files = record(terminal.files);
    return isDeepStrictEqual(JSON.parse(snapshot.state), state)
      && anchor.schemaVersion === 2 && anchor.slotId === state.slotId && anchor.sourceRoot === source.root
      && anchor.slotPath === resolve(source.root, source.config.source.slotPath) && anchor.configPath === source.configPath
      && isDeepStrictEqual(anchor.latestPublish, { runId: state.runId, sha: source.sha, configSha256: source.configSha256 })
      && owner.schemaVersion === 2 && owner.slotId === state.slotId && owner.sourceRoot === source.root
      && owner.repository === source.config.git.repository && owner.configPath === source.configPath
      && lock.runId === state.runId && lock.pid === coordinator.pid && isDeepStrictEqual(lock.identity, coordinator)
      && lock.coordinatorLease === state.coordinatorLease && terminal.runId === state.runId && terminal.slotId === state.slotId
      && record(terminal.command).id === previous.id && terminal.proofSha256 === previous.terminalSha256
      && (['anchor', 'owner', 'lock'] as const).every(key => record(files[key]).sha256 === metadataDigest(snapshot[key])
        && sameIdentity(record(record(files[key]).identity), snapshot.identities[key]));
  } catch { return false; }
}

/** 在原生身份查询之外，要求系统清单能看见当前观察者，且没有原 PID 或直属后代。 */
export async function absentWindowsJobProcesses(owner: number, root: number, signal: AbortSignal): Promise<boolean> {
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== 'win32' || process.arch !== 'x64' || !systemRoot || !/^[a-z]:[\\/]/iu.test(systemRoot)
    || ![owner, root].every(pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff)) return false;
  const command = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const filter = [owner, root].map(pid => `ProcessId=${pid} OR ParentProcessId=${pid}`).join(' OR ');
  const script = `$ErrorActionPreference='Stop'; $rows=@(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${process.pid} OR ${filter}' -Property ProcessId,ParentProcessId | Select-Object ProcessId,ParentProcessId); ConvertTo-Json -InputObject $rows -Compress`;
  const { stdout, stderr } = await promisify(execFile)(command, ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 4096, signal });
  const rows: unknown = JSON.parse(stdout);
  return !stderr.trim() && Array.isArray(rows) && rows.length === 1 && record(rows[0]).ProcessId === process.pid
    && record(rows[0]).ParentProcessId === process.ppid && ![owner, root].includes(process.ppid);
}
