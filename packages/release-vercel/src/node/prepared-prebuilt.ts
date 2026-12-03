import type { PreparedPrebuiltInput, PrebuiltReleaseState } from '../contracts.js';
import type { ManagedSession } from './managed-session-contracts.js';
import type { FrozenSource } from './managed-state-contracts.js';
import { assertActive, ReleaseError } from './errors.js';
import { pathExists } from './managed-io.js';
import { freezePrebuiltArtifact, prebuiltArtifactPaths } from './prebuilt-artifact.js';
import { managedPrebuiltContext, parsePrebuiltState } from './prebuilt-state.js';

export function readPreparedCandidate(input: PreparedPrebuiltInput, source: FrozenSource): PrebuiltReleaseState {
  const candidate = parsePrebuiltState(input.candidate, source, {
    developmentPush: 'not-attempted', releasePush: 'not-attempted',
    deploymentCreate: 'accepted', deploymentPromote: 'not-attempted',
    ...(source.config.delivery?.versionAlias && { versionAliasAssign: 'not-attempted' }),
  });
  if (!candidate?.stagedPredecessorId || candidate.acceptanceVerified || candidate.promotionVerified)
    throw new ReleaseError('RECOVERY_REQUIRED', { reason: 'PREPARED_PREBUILT_BINDING' });
  return structuredClone(candidate);
}

/** 新槽按已发布候选的摘要独立封存，不导入原槽的进程或文件身份。 */
export async function restorePreparedArtifact(session: ManagedSession, candidate: PrebuiltReleaseState,
  restoreOutput: PreparedPrebuiltInput['restoreOutput'], signal?: AbortSignal): Promise<void> {
  const { cwd } = session.execution, { config, sha } = session.slot.source;
  const context = managedPrebuiltContext(session);
  if (!context) throw new ReleaseError('SOURCE_UNSUPPORTED');
  const { root, uploadRoot } = prebuiltArtifactPaths(cwd);
  await session.slot.lock.assertOwned();
  if (await pathExists(root) || await pathExists(uploadRoot)) throw new ReleaseError('ARTIFACT_CHANGED', { reason: 'PREPARED_OUTPUT_EXISTS' });
  session.state.stage = 'artifact';
  await session.persist();
  await context.reserve(candidate.byteLength);
  await restoreOutput(root, signal);
  assertActive(signal);
  const artifact = await freezePrebuiltArtifact(cwd, config, sha, signal, bytes => context.reserve(bytes));
  if (artifact.artifactSha256 !== candidate.artifactSha256 || artifact.configSha256 !== candidate.configSha256
    || artifact.byteLength !== candidate.byteLength || artifact.files.length + artifact.links.length !== candidate.fileCount)
    throw new ReleaseError('ARTIFACT_CHANGED', { reason: 'PREPARED_ARTIFACT_DIGEST' });
  await context.save(candidate);
}
