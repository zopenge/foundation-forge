import { writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { ReleaseTransport } from '../contracts.js';
import { readBuildInfo } from './build-info-http.js';
import { assertDispositionSnapshot, readManagedDisposition } from './managed-disposition.js';
import { assertActive, record } from './errors.js';
import { assertPathChain, pathExists } from './managed-io.js';
import { inspectManagedRecovery, loadManagedPublication } from './managed-recovery.js';
import { request } from './vercel.js';
import { binding, hasUnpromotedResolution, proofPath, requireProof, unpromoted } from './unpromoted-proof.js';
import { previousPublication } from './previous-publication.js';

/** Resolve an isolated creation attempt without claiming the provider rejected it or promoting any deployment. */
export async function reconcileUnpromotedCreate(options: { cwd: string; runId: string; productionDeploymentId?: string;
  transport: Pick<ReleaseTransport, 'api'> & Partial<Pick<ReleaseTransport, 'buildInfo'>>;
  buildInfoHttp?: Parameters<typeof readBuildInfo>[3]; configPath?: string; signal?: AbortSignal; apply?: boolean; predecessorReceipt?: string }) {
  const { runId, transport, signal } = options;
  const { receipt, location: { paths }, reportExists } = await loadManagedPublication(options.cwd, options.configPath ?? 'release.config.json', undefined, signal);
  requireProof(reportExists && receipt.report.runId === runId, 'CREATE_SELECTION');
  const archive = await readManagedDisposition(paths, runId);
  requireProof(archive && archive.snapshot.publish && isDeepStrictEqual(JSON.parse(archive.snapshot.publish), receipt), 'CREATE_ARCHIVE');
  const guard = async () => {
    assertActive(signal);
    requireProof(!await pathExists(paths.lockPath) && !await pathExists(paths.recoveryLockPath), 'CREATE_OWNER_ACTIVE');
    await assertDispositionSnapshot(paths, archive, false);
  };
  await guard();
  requireProof(unpromoted(archive.stopped), 'CREATE_NOT_ABANDONABLE');
  const closed = await inspectManagedRecovery(archive.stopped, paths, signal);
  requireProof(closed.owner === 'inactive' && closed.processes === 'closed', 'CREATE_OWNER_ACTIVE');
  const { limits, vercel, buildInfo } = receipt.source.config;
  const origin = new URL(vercel.productionUrl), team = 'teamId=' + encodeURIComponent(vercel.teamId);
  const markerRead = (url: string, s: AbortSignal) => transport.buildInfo
    ? transport.buildInfo(url, s) : readBuildInfo(url, s, limits.maxOutputBytes, options.buildInfoHttp);
  const read = async (path: string, marker = false) => record(await request(s => marker
    ? markerRead(new URL(path, origin).href, s) : transport.api(path, s), limits.requestMs, signal));
  const project = await read(`/v9/projects/${vercel.projectId}?rollbackInfo=true&${team}`);
  const productionDeploymentId = record(record(project.targets).production).id ?? record(project.latestDeployment).id;
  requireProof(project.id === vercel.projectId && project.accountId === vercel.teamId && !project.link && !project.rollingRelease
    && typeof productionDeploymentId === 'string' && /^dpl_[A-Za-z0-9]{1,120}$/u.test(productionDeploymentId)
    && (!options.productionDeploymentId || options.productionDeploymentId === productionDeploymentId)
    && record(project.ssoProtection).deploymentType === 'all_except_custom_domains'
    && !['pending', 'in-progress'].includes(String(record(project.lastAliasRequest).jobStatus)), 'CREATE_PROJECT_CHANGED');
  const previous = options.predecessorReceipt === undefined ? undefined : await previousPublication(options.predecessorReceipt);
  const proof = await binding(paths, archive, productionDeploymentId, previous);
  const deployment = await read(`/v13/deployments/${productionDeploymentId}?${team}`);
  requireProof(deployment.id === productionDeploymentId && (deployment.projectId ?? record(deployment.project).id) === proof.projectId
    && (deployment.ownerId === undefined || deployment.ownerId === proof.teamId)
    && deployment.target === 'production' && deployment.readyState === 'READY' && Number(deployment.createdAt) < proof.startedAt
    && (record(deployment.gitSource).sha ?? record(deployment.meta).githubCommitSha) === proof.productionSha, 'CREATE_PREDECESSOR_CHANGED');
  const revision = await read(buildInfo.path, true), marker = await read('/.well-known/forge-prebuilt.json', true);
  requireProof(revision[buildInfo.revisionField] === proof.productionSha && marker.schemaVersion === 1
    && marker.sourceSha === proof.productionSha && marker.artifactSha256 === proof.productionArtifactSha256
    && marker.configSha256 === proof.productionConfigSha256, 'CREATE_MARKER_CHANGED');
  const list = await read(`/v6/deployments?projectId=${proof.projectId}&since=${proof.startedAt - 1}&limit=100&${team}`);
  requireProof(Array.isArray(list.deployments) && !list.deployments.length && record(list.pagination).count === 0
    && record(list.pagination).next == null, 'CREATE_DEPLOYMENTS_CHANGED');
  const alias = await read(`/v4/aliases/${origin.hostname}?${team}`);
  requireProof(alias.alias === origin.hostname && alias.projectId === proof.projectId && alias.deploymentId === productionDeploymentId
    && !alias.redirect && typeof alias.updatedAt === 'number' && alias.updatedAt > 0 && alias.updatedAt < proof.startedAt, 'CREATE_ALIAS_CHANGED');
  await guard();
  const path = proofPath(paths, runId);
  await assertPathChain(paths.sourceRoot, path);
  if (options.apply && !await pathExists(path)) {
    if (previous && options.predecessorReceipt)
      requireProof(isDeepStrictEqual(previous, await previousPublication(options.predecessorReceipt)), 'CREATE_PREDECESSOR_CHANGED');
    await writeFile(path, JSON.stringify({ ...proof, aliasUpdatedAt: alias.updatedAt, observedAt: Date.now(),
      ...(previous && { previousPublication: previous }) }) + '\n',
      { flag: 'wx', mode: 0o600, flush: true });
  }
  if (options.apply) requireProof(await hasUnpromotedResolution(paths, archive.stopped), 'CREATE_PROOF_MISSING');
  await guard();
  return proof;
}
