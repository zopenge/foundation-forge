import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ManagedPaths, ManagedState } from './managed-state-contracts.js';
import type { ManagedDisposition } from './managed-disposition.js';
import { readManagedDisposition } from './managed-disposition.js';
import { record, ReleaseError } from './errors.js';
import { assertPathChain, readBoundedJson } from './managed-io.js';
import { checkedPrevious } from './previous-publication.js';

export function requireProof(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new ReleaseError('RECOVERY_REQUIRED', { reason });
}

export const proofPath = (paths: ManagedPaths, runId: string) => resolve(dirname(paths.anchorPath), `unpromoted-${runId}.json`);

// Only a stopped --skip-domain create can be abandoned. The original unknown outcome stays in history.
export function unpromoted(state: ManagedState): boolean {
  const { prebuilt, effects, source } = state;
  return state.command === 'publish' && state.status === 'closed' && state.stage === 'deployment'
    && source.config.delivery?.concurrencyControl.mode === 'external-serialization'
    && !state.pendingPush && !state.completion && !prebuilt?.versionAlias && !effects.versionAliasAssign
    && prebuilt?.createEffect === 'unknown' && !prebuilt.deploymentId && !prebuilt.deploymentUrl
    && !prebuilt.acceptanceVerified && !prebuilt.promotionVerified && prebuilt.promoteEffect === 'not-attempted'
    && effects.deploymentCreate === 'unknown' && effects.deploymentPromote === 'not-attempted'
    && effects.developmentPush === 'not-attempted' && effects.releasePush === 'not-attempted'
    && state.processes.some(command => command.name === 'prebuilt-create' && command.status === 'closed');
}

export async function binding(paths: ManagedPaths, archive: ManagedDisposition, productionDeploymentId: string, external?: unknown) {
  const state = archive.stopped, { source, prebuilt } = state, { vercel, delivery } = source.config;
  const report = archive.outcome;
  requireProof(unpromoted(state) && report?.ok === false && report.command === 'publish' && report.stage === 'deployment'
    && report.processes?.status === 'closed' && isDeepStrictEqual(report.prebuilt, prebuilt)
    && isDeepStrictEqual(report.effects, state.effects) && !report.deployment && !report.completion
    && archive.files.publish && delivery && prebuilt && (!prebuilt.stagedPredecessorId || prebuilt.stagedPredecessorId === productionDeploymentId),
  'CREATE_NOT_ABANDONABLE');
  const start = Date.parse(report.startedAt);
  let previous: ManagedDisposition | undefined;
  for (const reference of state.history) {
    if (!reference.path.startsWith('history/')) continue;
    const item = await readManagedDisposition(paths, reference.path.slice(8, -5), reference.file);
    const successful = item?.outcome;
    if (!item || item.slotId !== state.slotId || !successful?.ok || successful.command !== 'publish'
      || !successful.prebuilt?.promotionVerified || successful.prebuilt.promoteEffect !== 'accepted'
      || successful.prebuilt.deploymentId !== productionDeploymentId || !successful.prebuilt.acceptanceVerified
      || !isDeepStrictEqual(item.stopped.source.config.vercel, vercel) || Date.parse(successful.finishedAt) > start) continue;
    previous = item; break;
  }
  const other = external === undefined ? undefined : checkedPrevious(external, archive, productionDeploymentId, start);
  const prior = previous?.outcome?.prebuilt ?? other, predecessorChecksum = previous?.checksum ?? other?.checksum;
  requireProof(predecessorChecksum && prior && Number.isFinite(start), 'VERIFIED_PREDECESSOR_MISSING');
  return { schemaVersion: 1, kind: 'unpromoted-create', runId: state.runId, slotId: state.slotId,
    teamId: vercel.teamId, projectId: vercel.projectId, scope: delivery.concurrencyControl.scope,
    sourceSha: source.sha, configSha256: source.configSha256, artifactSha256: prebuilt.artifactSha256,
    receiptSha256: archive.files.publish.sha256, archiveChecksum: archive.checksum, predecessorChecksum,
    productionDeploymentId, productionSha: prior.sourceSha, productionArtifactSha256: prior.artifactSha256,
    productionConfigSha256: prior.configSha256, startedAt: start };
}

export async function hasUnpromotedResolution(paths: ManagedPaths, state: ManagedState): Promise<boolean> {
  if (!unpromoted(state)) return false;
  const path = proofPath(paths, state.runId);
  await assertPathChain(paths.sourceRoot, path);
  const input = await readBoundedJson(path, 4096);
  if (input === undefined) return false;
  const { observedAt, aliasUpdatedAt, previousPublication, ...saved } = record(input);
  const archive = await readManagedDisposition(paths, state.runId);
  requireProof(archive && isDeepStrictEqual(archive.stopped, state) && typeof saved.productionDeploymentId === 'string', 'CREATE_PROOF_SOURCE');
  const expected = await binding(paths, archive, saved.productionDeploymentId, previousPublication);
  requireProof(isDeepStrictEqual(saved, expected) && typeof aliasUpdatedAt === 'number' && aliasUpdatedAt > 0 && aliasUpdatedAt < expected.startedAt
    && typeof observedAt === 'number' && observedAt >= Date.parse(archive.recordedAt), 'CREATE_PROOF_CONFLICT');
  return true;
}
