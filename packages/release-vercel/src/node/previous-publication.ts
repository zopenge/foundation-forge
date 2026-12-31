import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { record, ReleaseError } from './errors.js';
import { readBoundedText } from './managed-io.js';
import type { ManagedDisposition } from './managed-disposition.js';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const invalid = () => new ReleaseError('RECOVERY_REQUIRED', { reason: 'VERIFIED_PREDECESSOR_MISSING' });
interface Prior {
  readonly runId: string; readonly sourceSha: string; readonly artifactSha256: string; readonly configSha256: string;
  readonly deploymentId: string; readonly teamId: string; readonly projectId: string; readonly receiptSha256: string;
  readonly recordedAt: number;
}

/** A new checkout can have a predecessor from another publisher. Require its original, completed
 * receipt before attempting the same immutable deployment, public marker, timeline and alias checks. */
export async function previousPublication(path: string): Promise<Prior> {
  try {
    if (!isAbsolute(path) || await realpath(path) !== path) throw invalid();
    const before = await lstat(path, { bigint: true });
    const text = await readBoundedText(path, 65_536), after = await lstat(path, { bigint: true });
    if (!text || before.nlink !== 1n || before.dev !== after.dev || before.ino !== after.ino
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw invalid();
    const report = record(record(JSON.parse(text)).report), deployment = record(report.deployment), prebuilt = record(report.prebuilt);
    const effects = record(report.effects), completion = record(report.completion), context = record(completion.context);
    if (report.schemaVersion !== 2 || report.command !== 'publish' || report.ok !== true || report.error
      || record(report.processes).status !== 'closed' || record(report.coordination).status === 'HELD'
      || effects.deploymentCreate !== 'accepted' || effects.deploymentPromote !== 'accepted'
      || Object.values(effects).includes('unknown') || prebuilt.acceptanceVerified !== true || prebuilt.promotionVerified !== true
      || deployment.state !== 'READY' || deployment.id !== prebuilt.deploymentId || deployment.projectId !== context.projectId
      || deployment.sha !== report.candidateSha || report.candidateSha !== prebuilt.sourceSha || report.configSha256 !== prebuilt.configSha256
      || completion.status !== 'completed' || !['deploymentId', 'artifactSha256', 'configSha256', 'sourceSha'].every(key => context[key] === prebuilt[key]))
      throw invalid();
    return { runId: report.runId, deploymentId: deployment.id, teamId: context.teamId, projectId: context.projectId,
      sourceSha: prebuilt.sourceSha, artifactSha256: prebuilt.artifactSha256, configSha256: prebuilt.configSha256,
      receiptSha256: digest(text), recordedAt: Math.max(Number(before.birthtimeMs), Number(before.mtimeMs)) } as Prior;
  } catch { throw invalid(); }
}

/** Keep only the bound projection, never a path supplied by an old archive or arbitrary receipt fields. */
export function checkedPrevious(value: unknown, archive: ManagedDisposition, deploymentId: string, start: number) {
  const prior = record(value), { vercel } = archive.stopped.source.config;
  if (archive.stopped.history.length || Object.keys(prior).length !== 9 || prior.deploymentId !== deploymentId
    || prior.projectId !== vercel.projectId || prior.teamId !== vercel.teamId || prior.runId === archive.stopped.runId
    || typeof prior.runId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(prior.runId)
    || typeof prior.sourceSha !== 'string' || !/^[0-9a-f]{40}$/u.test(prior.sourceSha)
    || typeof prior.recordedAt !== 'number' || !Number.isSafeInteger(prior.recordedAt) || prior.recordedAt <= 0 || prior.recordedAt >= start
    || !['receiptSha256', 'artifactSha256', 'configSha256'].every(key => typeof prior[key] === 'string' && /^[a-f0-9]{64}$/u.test(prior[key])))
    throw invalid();
  return { ...value as Prior, checksum: digest(JSON.stringify(value)) };
}
