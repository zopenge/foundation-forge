import type { NodeHttpTransportOptions } from '@openge/forge-http-transport';
import type { PrebuiltReleaseState, ReleaseConfig, ReleaseTransport } from '../contracts.js';
import type { ManagedState, PrebuiltEffectResolution } from './managed-state-contracts.js';
import type { Execution } from './execution.js';
import type { CandidateMarkerHeaders } from './candidate-marker-auth.js';
import { createPrebuiltTransport, PrebuiltVerification, type PrebuiltAccess } from './prebuilt-vercel.js';
import { assertActive, ReleaseError } from './errors.js';
import { observeVersionAlias } from './prebuilt-alias.js';

/** 原始回执不改写；返回本次独立观察到的状态，不能用当前 manifest 补造旧绑定。 */
export async function observePrebuiltCandidate(config: ReleaseConfig, state: PrebuiltReleaseState | undefined,
  transport: PrebuiltAccess, signal?: AbortSignal, purpose?: 'status') {
  if (!state?.deploymentId) throw new ReleaseError('RECOVERY_REQUIRED', { reason: 'PREBUILT_CANDIDATE_ID_MISSING' });
  const verify = new PrebuiltVerification(config, transport, signal);
  return verify.observeReads(async read => {
    await read.project(undefined, true); const deployment = await read.ready(state, purpose);
    const observed: PrebuiltReleaseState = { ...state, createEffect: 'accepted' };
    if (state.versionAlias && (purpose !== 'status' || state.versionAlias.effect !== 'not-attempted')) {
      await observeVersionAlias(read, state);
      observed.versionAlias = { ...state.versionAlias, effect: 'accepted', verified: true };
    }
    if (state.promoteEffect !== 'not-attempted') {
      await read.alias(state); observed.promoteEffect = 'accepted'; observed.promotionVerified = true;
    }
    return { deployment, observed };
  });
}
export function hasUnresolvedPrebuiltEffect(state: ManagedState): boolean {
  const candidate = state.prebuilt;
  return !!candidate && (candidate.createEffect === 'unknown' || candidate.promoteEffect === 'unknown'
    || (candidate.promoteEffect === 'accepted' && !candidate.promotionVerified)
    || candidate.versionAlias?.effect === 'unknown' || (candidate.versionAlias?.effect === 'accepted' && !candidate.versionAlias.verified));
}
export async function assertPrebuiltEffectObserved(state: ManagedState, execution: Execution, transport?: ReleaseTransport, http?: NodeHttpTransportOptions,
  candidateMarkerHeaders?: CandidateMarkerHeaders, apiHttp?: NodeHttpTransportOptions): Promise<PrebuiltEffectResolution | undefined> {
  if (!hasUnresolvedPrebuiltEffect(state)) return;
  const candidate = state.prebuilt; if (!candidate) return;
  if (!candidate.deploymentId) throw new ReleaseError('RECOVERY_REQUIRED', { reason: 'PREBUILT_CREATE_UNKNOWN', runId: state.runId });
  const verify = new PrebuiltVerification(state.source.config,
    createPrebuiltTransport(execution, state.source.config, false, http, transport, candidateMarkerHeaders, apiHttp), execution.signal);
  await verify.project(undefined, true); await verify.candidate(candidate);
  let versionAlias: PrebuiltEffectResolution['versionAlias'];
  if (candidate.versionAlias && candidate.versionAlias.effect !== 'not-attempted') {
    await verify.ready(candidate); await observeVersionAlias(verify, candidate);
    versionAlias = { hostname: candidate.versionAlias.hostname, verified: true };
  }
  let promotion: PrebuiltEffectResolution['promotion'] = 'not-attempted';
  if (candidate.promoteEffect !== 'not-attempted') {
    try {
      promotion = await verify.promotion(candidate) === 'failed' ? 'failed' : 'succeeded';
      if (promotion === 'succeeded') { await verify.ready(candidate); await verify.alias(candidate); }
    }
    catch (error) {
      assertActive(execution.signal);
      if (error instanceof ReleaseError && error.code === 'ALIAS_MISMATCH') throw new ReleaseError('RECOVERY_REQUIRED', {
        reason: 'PREBUILT_PROMOTION_UNRESOLVED', runId: state.runId, deploymentId: candidate.deploymentId });
      throw error;
    }
  }
  return { schemaVersion: 1, runId: state.runId, sourceSha: state.source.sha, configSha256: state.source.configSha256,
    artifactSha256: candidate.artifactSha256, deploymentId: candidate.deploymentId,
    promotion, ...(versionAlias ? { versionAlias } : {}), observedAt: new Date().toISOString() };
}
/** 观察证据必须引用同一槽中已封存的原始意图；不能只凭 runId 消除未知效果。 */
export function matchesPrebuiltResolution(state: ManagedState, proof: PrebuiltEffectResolution): boolean {
  const candidate = state.prebuilt;
  return !!candidate && state.runId === proof.runId && state.source.sha === proof.sourceSha
    && state.source.configSha256 === proof.configSha256 && candidate.artifactSha256 === proof.artifactSha256
    && candidate.deploymentId === proof.deploymentId
    && (candidate.versionAlias && candidate.versionAlias.effect !== 'not-attempted'
      ? proof.versionAlias?.hostname === candidate.versionAlias.hostname && proof.versionAlias.verified === true : proof.versionAlias === undefined)
    && (candidate.promoteEffect === 'not-attempted' ? proof.promotion === 'not-attempted' : ['succeeded', 'failed'].includes(proof.promotion));
}
