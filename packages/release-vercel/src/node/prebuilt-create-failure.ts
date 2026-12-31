import { resolve } from 'node:path';
import type { PrebuiltCreateRejection, PrebuiltReleaseState, ReleaseConfig } from '../contracts.js';
import type { FrozenSource } from './managed-state-contracts.js';
import { record, ReleaseError } from './errors.js';
import { readBoundedJson } from './managed-io.js';

// 仅在隔离的 CLI 子进程内旁听，不更改请求、响应或重试。只保留最后一次 429 的白名单字段。
export const observeCreateResponse = String.raw`
  import { subscribe } from 'node:diagnostics_channel';
  import { writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  const directory = process.argv[process.argv.indexOf('--global-config') + 1];
  const team = process.argv[process.argv.indexOf('--scope') + 1];
  let attempts = 0, transmissions = 0, limited;
  const seen = new WeakSet(), trusted = new WeakSet();
  subscribe('undici:request:create', ({request}) => {
    try {
      if (request.method !== 'POST' || !/^\/v\d+\/deployments(?:\?|$)/.test(request.path)) return;
      attempts++;
      seen.add(request);
    } catch { attempts++; }
  });
  subscribe('undici:client:sendHeaders', ({request, socket}) => {
    if (!seen.has(request)) return;
    transmissions++;
    if (socket?.authorized === true && socket.servername === 'api.vercel.com') trusted.add(request);
  });
  subscribe('undici:request:headers', ({request, response}) => {
    try {
      if (!seen.has(request) || response.statusCode !== 429) return;
      const query = new URL(request.path, request.origin);
      const authenticated = trusted.has(request) && query.origin === 'https://api.vercel.com' &&
        query.pathname === '/v13/deployments' && !!team && query.searchParams.getAll('teamId').join(',') === team;
      const headers = new Headers();
      for (let i = 0; i < response.headers.length; i += 2) headers.append(String(response.headers[i]), String(response.headers[i+1]));
      const id = headers.get('x-vercel-id'), retry = headers.get('retry-after');
      limited = { authenticated, status: 429,
        requestId: id && /^[a-z0-9]{3,8}::[a-zA-Z0-9:_-]{4,120}$/.test(id) ? id : undefined,
        retryAfter: retry && /^\d{1,7}$/.test(retry) ? retry : undefined };
    } catch { limited = undefined; }
  });
  process.once('exit', code => {
    if (code !== 1 || !limited || !directory) return;
    try { writeFileSync(join(directory, 'create-response.json'), JSON.stringify({ attempts, transmissions, ...limited }), { flag: 'wx', mode: 0o600 }); }
    catch { /* Missing evidence keeps the outcome unknown. */ }
  });
`;

export function createFailureDetails(stdout: string, stderr: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout); } catch { /* Plain errors can still name a known quota. */ }
  const envelope = record(parsed), error = record(envelope.error);
  const reason = envelope.status === 'error' && envelope.reason === 'deploy_failed' && !('deployment' in envelope || 'id' in envelope)
    ? 'deploy_failed' : undefined;
  const code = typeof error.code === 'string' && ['rate_limited', 'forbidden', 'size_limit_exceeded', 'invalid_request'].includes(error.code)
    ? error.code : undefined;
  const limit = /\bapi-deployments-(?:free-)?per-(?:day|hour)\b/u.exec(stdout + '\n' + stderr)?.[0];
  const retry = envelope.retryAfter;
  const network = /\b(?:UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|EAI_AGAIN|ECONNRESET|ENOTFOUND|ECONNREFUSED|fetch failed)\b/u.exec(stdout + '\n' + stderr)?.[0];
  const result = { ...(reason ? { reason } : {}), ...(code ? { code } : {}), ...(limit ? { limit } : {}),
    ...(network ? { network } : {}),
    ...(typeof retry === 'number' && Number.isSafeInteger(retry) && retry >= 0 && retry <= 604800 ? { retryAfterSeconds: retry } : {}) };
  return Object.keys(result).length ? { createFailure: result } : {};
}

const requestId = /^[a-z0-9]{3,8}::[a-zA-Z0-9:_-]{4,120}$/u;
const deployment = /^dpl_[a-zA-Z0-9]{1,120}$/u;
const validRetry = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 604800;

export function matchesCreateRejection(item: Record<string, unknown>, source: FrozenSource, runId: unknown): boolean {
  const proof = record(item.createRejection);
  return Object.keys(proof).length === (proof.retryAfterSeconds === undefined ? 9 : 10)
    && typeof runId === 'string' && /^[a-f0-9-]{36}$/u.test(runId) && proof.runId === runId
    && proof.sourceSha === source.sha && proof.configSha256 === source.configSha256 && proof.artifactSha256 === item.artifactSha256
    && proof.teamId === source.config.vercel.teamId && proof.projectId === source.config.vercel.projectId
    && typeof proof.productionDeploymentId === 'string' && deployment.test(proof.productionDeploymentId)
    && (item.stagedPredecessorId === undefined || item.stagedPredecessorId === proof.productionDeploymentId)
    && proof.status === 429 && typeof proof.requestId === 'string' && requestId.test(proof.requestId)
    && (proof.retryAfterSeconds === undefined || validRetry(proof.retryAfterSeconds))
    && item.deploymentId === undefined && item.deploymentUrl === undefined;
}

/** CLI 文本只用于诊断。单次可信创建请求被限流才可记录拒绝，多次请求不能排除先前成功。 */
export async function inspectCreateFailure(error: unknown, directory: string, state: PrebuiltReleaseState,
  vercel: ReleaseConfig['vercel'], runId: string | undefined, predecessor: unknown) {
  if (!(error instanceof ReleaseError) || error.code !== 'VERCEL_API' || error.details.step !== 'prebuilt-create'
    || error.details.termination !== 'exit' || error.details.exitCode !== 1) return;
  const wire = record(await readBoundedJson(resolve(directory, 'create-response.json'), 1024).catch(() => undefined));
  if (wire.status !== 429 || !Number.isSafeInteger(wire.attempts) || Number(wire.attempts) < 1) return;
  const id = typeof wire.requestId === 'string' && requestId.test(wire.requestId) ? wire.requestId : undefined;
  const seconds = typeof wire.retryAfter === 'string' && /^\d{1,7}$/u.test(wire.retryAfter) ? Number(wire.retryAfter) : undefined;
  const retry = validRetry(seconds) && seconds !== undefined ? { retryAfterSeconds: seconds } : {};
  const diagnostic = record(error.details.createFailure);
  const failure = new ReleaseError(error.code, { ...error.details, createFailure: { ...diagnostic, status: 429,
    attempts: wire.attempts, ...(id ? { requestId: id } : {}), ...retry } });
  let rejection: PrebuiltCreateRejection | undefined;
  if (wire.authenticated === true && wire.attempts === 1 && wire.transmissions === 1 && id && runId && typeof predecessor === 'string'
    && deployment.test(predecessor) && diagnostic.reason === 'deploy_failed' && state.createEffect === 'unknown' && !state.deploymentId) {
    rejection = { runId, teamId: vercel.teamId, projectId: vercel.projectId, productionDeploymentId: predecessor,
      sourceSha: state.sourceSha, configSha256: state.configSha256, artifactSha256: state.artifactSha256, status: 429, requestId: id, ...retry };
  }
  return { failure, rejection };
}
