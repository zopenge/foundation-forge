import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { record } from './errors.js';
import { hasVerifiedManagedStop } from './managed-closure.js';
import { managedCommandIdentities } from './managed-observation.js';
import { parseManagedReceipt } from './managed-state.js';
import type { ManagedState } from './managed-state-contracts.js';
import type { RetirementSnapshot } from './retirement-contracts.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

export function drainedAcceptanceCandidate(state: ManagedState) {
  const candidate = state.prebuilt;
  if (state.stage !== 'acceptance' || state.status !== 'unknown' || state.command !== 'publish'
    || state.coordinatorLease !== 'native-directory' || state.processes.every(hasVerifiedManagedStop)
    || !state.source.config.delivery || !state.checkoutIdentity || !candidate?.deploymentId || !candidate.deploymentUrl
    || candidate.sourceSha !== state.source.sha || candidate.configSha256 !== state.source.configSha256
    || candidate.createEffect !== 'accepted' || candidate.promoteEffect !== 'not-attempted'
    || candidate.acceptanceVerified || candidate.promotionVerified || candidate.versionAlias
    || Object.keys(state.effects).length !== 4
    || state.effects.developmentPush !== 'not-attempted' || state.effects.releasePush !== 'not-attempted'
    || state.effects.deploymentCreate !== 'accepted' || state.effects.deploymentPromote !== 'not-attempted'
    || state.effects.versionAliasAssign !== undefined) return;
  return candidate;
}

export function drainedCompletionVerification(state: ManagedState) {
  const { prebuilt, completion, source } = state;
  if (state.command !== 'verify' || state.coordinatorLease !== 'native-directory'
    || state.stage !== 'acceptance' || state.status !== 'unknown' || !state.completionInput
    || !source.config.completion || !source.config.delivery || completion?.status !== 'failed'
    || completion.publicationRunId === state.runId || !uuid.test(completion.publicationRunId)
    || completion.attempts.some(attempt => attempt.runId === state.runId)
    || !prebuilt?.deploymentId || !prebuilt.deploymentUrl || prebuilt.versionAlias
    || prebuilt.sourceSha !== source.sha || prebuilt.configSha256 !== source.configSha256
    || prebuilt.createEffect !== 'accepted' || prebuilt.promoteEffect !== 'accepted'
    || !prebuilt.acceptanceVerified || !prebuilt.promotionVerified
    || !isDeepStrictEqual(state.effects, { developmentPush: 'not-attempted', releasePush: 'not-attempted',
      deploymentCreate: 'accepted', deploymentPromote: 'accepted' })) return;
  return completion;
}

/** 从原失败收据和 Windows Job 空集合见证识别最后一个可复核的命令，保留原 unknown。 */
export function isDrainedRetirementSnapshot(state: ManagedState, snapshot: RetirementSnapshot): boolean {
  const { source } = state, command = state.processes.at(-1), candidate = drainedAcceptanceCandidate(state);
  const verification = drainedCompletionVerification(state), acceptance = candidate || verification;
  const preparing = state.stage === 'prepare' && state.command === 'publish' && source.config.delivery?.mode === 'prebuilt';
  if (state.host.platform !== 'win32' || state.status !== 'unknown'
    || source.config.source.mode !== 'managed-commit' || state.pendingPush || state.prebuiltResolutions
    || (!verification && (!['check', 'publish'].includes(state.command) || state.completion || state.completionInput
      || (!candidate && ((!preparing && state.stage !== 'checks') || state.prebuilt || Object.values(state.effects).some(effect => effect !== 'not-attempted'))))) || !command
    || command.kind !== undefined || command.status !== 'unknown' || command.observationComplete || command.notStarted || command.terminalSha256
    || !uuid.test(state.runId) || !uuid.test(command.id) || !state.processes.slice(0, -1).every(hasVerifiedManagedStop)
    || state.processes.some(item => item !== command && item.id === command.id)) return false;
  const steps = preparing ? source.config.source.prepare : acceptance ? source.config.acceptance : source.config.checks;
  const prefixName = preparing ? 'prepare' : acceptance ? 'acceptance' : 'check';
  if (!steps.some((_, index) => command.name === `${prefixName}:${String(index)}`)) return false;
  const { closure, identity, scope } = command, owned = closure?.ownedScope;
  const prefix = `${state.runId}:${command.id}:`;
  if (!identity || command.pid !== identity.pid || !scope || !uuid.test(scope.scopeId) || !scope.binding.startsWith(prefix)
    || !uuid.test(scope.binding.slice(prefix.length)) || !closure || closure.termination !== 'termination-failure'
    || (preparing ? closure.requestedTermination !== 'abort' || closure.exitCode !== null
      : closure.requestedTermination !== undefined || !Number.isSafeInteger(closure.exitCode) || (verification && closure.exitCode !== 0))
    || !Number.isFinite(Date.parse(closure.observedAt))
    || owned?.status !== 'unknown' || owned.reason !== (preparing ? 'terminated' : 'descendants-remained') || owned.empty !== true
    || owned.scopeId !== scope.scopeId || owned.binding !== scope.binding || !Number.isFinite(Date.parse(owned.observedAt))
    || !isDeepStrictEqual(owned.rootIdentity, identity)) return false;
  const text = state.command === 'check' ? snapshot.check : snapshot.publish;
  if (text === null) return false;
  try {
    if (!isDeepStrictEqual(JSON.parse(snapshot.state), state)) return false;
    const receipt = parseManagedReceipt(JSON.parse(text) as unknown, source, state.slotId), report = receipt.report;
    const slot = resolve(source.root, source.config.source.slotPath);
    const anchor = record(JSON.parse(snapshot.anchor) as unknown), latest = record(anchor.latestPublish);
    if (anchor.slotId !== state.slotId || anchor.sourceRoot !== source.root || anchor.configPath !== source.configPath || anchor.slotPath !== slot
      || (state.command !== 'check' && (latest.runId !== (verification?.publicationRunId ?? state.runId)
        || latest.sha !== source.sha || latest.configSha256 !== source.configSha256))) return false;
    if (acceptance || preparing) {
      const owner = record(JSON.parse(snapshot.owner) as unknown), lock = record(JSON.parse(snapshot.lock) as unknown);
      if (anchor.schemaVersion !== 2 || owner.schemaVersion !== 2 || owner.slotId !== state.slotId || owner.sourceRoot !== source.root
        || owner.configPath !== source.configPath || owner.repository !== source.config.git.repository || lock.runId !== state.runId
        || lock.pid !== state.coordinator.pid || lock.coordinatorLease !== state.coordinatorLease || !isDeepStrictEqual(lock.identity, state.coordinator)
        || typeof lock.token !== 'string' || !uuid.test(lock.token)) return false;
    }
    if (verification) return isDeepStrictEqual(receipt.source, source) && report.command === 'publish'
      && report.runId === verification.publicationRunId && report.slotId === state.slotId
      && !report.ok && report.stage === 'completion' && report.sourceRoot === source.root
      && report.executionRoot === resolve(slot, 'checkout') && report.configPath === source.configPath
      && report.processes?.status === 'closed' && isDeepStrictEqual(report.effects, state.effects)
      && isDeepStrictEqual(report.prebuilt, state.prebuilt) && isDeepStrictEqual(report.completion, verification);
    const knownCount = new Set(state.processes.flatMap(managedCommandIdentities).map(item => `${item.pid}:${item.startToken}`)).size;
    if (!isDeepStrictEqual(receipt.source, source) || report.command !== state.command || report.runId !== state.runId || report.slotId !== state.slotId
      || report.ok || report.stage !== state.stage || report.sourceRoot !== source.root || report.executionRoot !== resolve(slot, 'checkout')
      || report.configPath !== source.configPath || report.processes?.status !== 'unknown' || report.processes.knownCount !== knownCount
      || !isDeepStrictEqual(report.prebuilt, candidate) || report.deployment || report.completion || !isDeepStrictEqual(report.effects, state.effects)) return false;
    // 受控中断只核对停止事实。原始磁盘读数必须独立证明越界，并与同一命令的终止记录一致。
    if (preparing) {
      const budget = report.budget, limits = source.config.source;
      if (report.error?.code !== 'BUDGET_EXCEEDED' || budget?.observationsComplete !== true || !(budget.sampleCount > 0)) return false;
      const { bytes, freeBytes, step, commandTermination, commandExitCode, commandObservedAt } = report.error.details;
      return step === command.name && commandTermination === closure.requestedTermination && commandExitCode === closure.exitCode
        && commandObservedAt === closure.observedAt && typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0
        && typeof freeBytes === 'number' && Number.isSafeInteger(freeBytes) && freeBytes >= 0
        && budget.maxObservedBytes >= bytes && budget.minObservedFreeBytes <= freeBytes
        && (freeBytes < limits.minFreeBytes || bytes > limits.maxBytes);
    }
    if (report.error?.code !== 'PROCESS_STATE_UNKNOWN') return false;
    const detail = report.error.details, diagnostics = detail.diagnostics;
    return detail.reason === 'CLOSURE_UNPROVEN' && detail.commandId === command.id && detail.step === command.name
      && detail.identified === true && detail.termination === closure.termination && detail.exitCode === closure.exitCode
      && detail.scopeReason === owned.reason && detail.empty === true && Array.isArray(diagnostics)
      && diagnostics.length === 1 && record(diagnostics[0]).code === 'COMMAND_SCOPE_UNKNOWN';
  } catch { return false; }
}
