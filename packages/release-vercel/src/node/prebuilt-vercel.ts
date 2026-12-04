import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import type { NodeHttpTransportOptions } from '@openge/forge-http-transport';
import type { PrebuiltMarkerCandidate, PrebuiltReleaseState, ReleaseConfig, ReleaseDeployment, ReleaseTransport, VersionAliasAssignment, VersionAliasBinding, VersionAliasTransport } from '../contracts.js';
import type { CandidateMarkerHeaders } from './candidate-marker-auth.js';
import { assertActive, record, ReleaseError } from './errors.js';
import type { Execution } from './execution.js';
import { matchesPrebuiltMarker, parsePrebuiltMarker, prebuiltMarkerPath, type PrebuiltMarkerIdentity } from './prebuilt-artifact.js';
import { request } from './vercel.js';
import { prebuiltApiOnce } from './prebuilt-http.js';
import { readBuildInfo } from './build-info-http.js';
import { versionAliasOrigin } from './version-alias.js';

const idPattern = /^dpl_[a-zA-Z0-9]{1,120}$/u;
const predecessorMarkerRequestMs = 5000;
const productionPropagationMs = 30_000;
export function candidateId(value: unknown): string {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new ReleaseError('DEPLOYMENT_SOURCE', { reason: 'DEPLOYMENT_ID' });
  return value;
}
export function candidateOrigin(value: unknown): string {
  if (typeof value !== 'string') throw new ReleaseError('DEPLOYMENT_SOURCE');
  let parsed: URL; try { parsed = new URL(value.startsWith('https://') ? value : `https://${value}`); } catch { throw new ReleaseError('DEPLOYMENT_SOURCE'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.pathname !== '/'
    || parsed.search || parsed.hash || !/^[a-zA-Z0-9-]+\.vercel\.app$/u.test(parsed.hostname)) throw new ReleaseError('DEPLOYMENT_SOURCE', { reason: 'DEPLOYMENT_URL' });
  return parsed.origin;
}

/** 单次公开 API 写入；固定 CLI 的 promote 内部会重试 POST，不能用于未决效果协议。 */
export async function promotePrebuiltOnce(config: ReleaseConfig, deploymentId: string, signal: AbortSignal, apiHttp?: NodeHttpTransportOptions): Promise<void> {
  const path = `/v10/projects/${encodeURIComponent(config.vercel.projectId)}/promote/${candidateId(deploymentId)}?teamId=${encodeURIComponent(config.vercel.teamId)}`;
  await prebuiltApiOnce(config, path, 'POST', '{}', signal, { acceptStatuses: [201, 202], http: apiHttp });
}
function aliasHostname(config: ReleaseConfig, hostname: string): string {
  const sha = /-([a-f0-9]{40})\.vercel\.app$/u.exec(hostname)?.[1];
  if (!sha || versionAliasOrigin(config, sha) !== `https://${hostname}`) throw new ReleaseError('CONFIG_INVALID', { field: 'delivery.versionAlias' });
  return encodeURIComponent(hostname);
}
function jsonBody(body: Buffer): Record<string, unknown> {
  try { return record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown); }
  catch { throw new ReleaseError('VERCEL_API', { reason: 'INVALID_JSON' }); }
}
async function readApiOnce(config: ReleaseConfig, path: string, signal: AbortSignal, allowMissing: boolean, timeoutMs: number, apiHttp?: NodeHttpTransportOptions) {
  try { return await prebuiltApiOnce(config, path, 'GET', '', signal, { acceptStatuses: allowMissing ? [200, 404] : [200], timeoutMs, http: apiHttp }); }
  catch (error) {
    if (error instanceof ReleaseError) throw error;
    throw new ReleaseError('VERCEL_API', { reason: 'REQUEST_UNCONFIRMED' });
  }
}
export async function readPrebuiltVersionAlias(config: ReleaseConfig, hostname: string, signal: AbortSignal, timeoutMs = config.limits.requestMs,
  apiHttp?: NodeHttpTransportOptions): Promise<VersionAliasBinding | undefined> {
  const path = `/v4/aliases/${aliasHostname(config, hostname)}?teamId=${encodeURIComponent(config.vercel.teamId)}`;
  const response = await readApiOnce(config, path, signal, true, timeoutMs, apiHttp);
  if (response.status === 404) return;
  const value = jsonBody(response.body);
  if (value.alias !== hostname || typeof value.projectId !== 'string' || typeof value.deploymentId !== 'string'
    || value.redirect != null || value.microfrontends != null || value.deletedAt != null)
    throw new ReleaseError('VERSION_ALIAS_CONFLICT', { reason: 'DIRECT_BINDING_UNCONFIRMED' });
  return { alias: hostname, projectId: value.projectId, deploymentId: value.deploymentId, routing: 'direct' };
}
export async function assignPrebuiltVersionAliasOnce(config: ReleaseConfig, deploymentId: string, hostname: string,
  signal: AbortSignal, apiHttp?: NodeHttpTransportOptions): Promise<VersionAliasAssignment> {
  aliasHostname(config, hostname);
  const path = `/v2/deployments/${candidateId(deploymentId)}/aliases?teamId=${encodeURIComponent(config.vercel.teamId)}`;
  const response = await prebuiltApiOnce(config, path, 'POST', JSON.stringify({ alias: hostname }), signal, { http: apiHttp });
  const value = jsonBody(response.body);
  if (value.alias !== hostname || typeof value.uid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(value.uid)
    || (value.oldDeploymentId !== undefined && typeof value.oldDeploymentId !== 'string'))
    throw new ReleaseError('VERCEL_API', { reason: 'VERSION_ALIAS_RESPONSE' });
  return { alias: hostname, uid: value.uid, ...(typeof value.oldDeploymentId === 'string' ? { oldDeploymentId: value.oldDeploymentId } : {}) };
}
export interface PrebuiltAccess {
  readonly transport: ReleaseTransport;
  readonly observe?: <T>(signal: AbortSignal | undefined, deadline: number | undefined,
    operation: (access: PrebuiltAccess, signal: AbortSignal) => Promise<T>) => Promise<T>;
  readonly candidateMarker?: (url: string, candidate: PrebuiltMarkerCandidate, signal: AbortSignal | undefined, deadline: number) => Promise<unknown>;
  readonly publicBuildInfo?: (url: string, signal: AbortSignal | undefined, timeoutMs: number) => Promise<unknown>;
  apiRead(path: string, signal: AbortSignal | undefined, deadline?: number): Promise<unknown>;
  aliasRead(adapter: VersionAliasTransport, hostname: string, signal: AbortSignal | undefined, deadline?: number): Promise<VersionAliasBinding | undefined>;
}
function deploymentTimeRemaining(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ReleaseError('DEPLOYMENT_TIMEOUT');
  return remaining;
}
function requestLimit(config: ReleaseConfig, deadline?: number): number {
  return deadline === undefined ? config.limits.requestMs : Math.min(config.limits.requestMs, deploymentTimeRemaining(deadline));
}
type RequestObserver = Execution['observeRequest'];
async function nativeRead<T>(observe: RequestObserver, config: ReleaseConfig, operation: (signal: AbortSignal, timeoutMs: number) => Promise<T>,
  signal?: AbortSignal, deadline?: number): Promise<T> {
  const value = await observe(combined => operation(combined, requestLimit(config, deadline)), signal);
  assertActive(signal);
  if (deadline !== undefined && deadline <= Date.now()) throw new ReleaseError('DEPLOYMENT_TIMEOUT');
  return value;
}
async function nativeApiRead(observe: RequestObserver, config: ReleaseConfig, path: string, signal?: AbortSignal, deadline?: number,
  apiHttp?: NodeHttpTransportOptions): Promise<unknown> {
  return nativeRead(observe, config, async (combined, timeoutMs) => jsonBody((await readApiOnce(config, path, combined, false, timeoutMs, apiHttp)).body), signal, deadline);
}
async function nativeAliasRead(observe: RequestObserver, config: ReleaseConfig, hostname: string, signal?: AbortSignal, deadline?: number, apiHttp?: NodeHttpTransportOptions) {
  try { return await nativeRead(observe, config, (combined, timeoutMs) => readPrebuiltVersionAlias(config, hostname, combined, timeoutMs, apiHttp), signal, deadline); }
  catch (error) {
    if (error instanceof ReleaseError && error.code === 'DEPLOYMENT_TIMEOUT') throw new ReleaseError('RECOVERY_REQUIRED', { reason: 'VERSION_ALIAS_UNCONFIRMED' });
    throw error;
  }
}

async function readCandidateMarker(config: ReleaseConfig, url: string, candidate: PrebuiltMarkerCandidate,
  resolveHeaders: CandidateMarkerHeaders, http: NodeHttpTransportOptions | undefined, signal: AbortSignal | undefined, deadline: number) {
  const credentialBudget = deploymentTimeRemaining(deadline);
  let headers: Headers | undefined;
  try { headers = await request(combined => resolveHeaders(candidate, combined), credentialBudget, signal); }
  catch (error) {
    if (error instanceof ReleaseError && error.code === 'VERCEL_API' && error.details.reason === 'REQUEST_TIMEOUT')
      throw new ReleaseError('AUTH_REQUIRED', { reason: 'CANDIDATE_MARKER_AUTH_TIMEOUT' });
    throw error;
  }

  assertActive(signal);
  if (Date.now() >= deadline) throw new ReleaseError('AUTH_REQUIRED', { reason: 'CANDIDATE_MARKER_AUTH_TIMEOUT' });
  const value = await readNativeBuildInfo(config, url, signal, requestLimit(config, deadline), http, headers);
  deploymentTimeRemaining(deadline);
  return value;
}
async function readNativeBuildInfo(config: ReleaseConfig, url: string, signal: AbortSignal | undefined, requestMs: number,
  http: NodeHttpTransportOptions | undefined, headers?: Headers): Promise<unknown> {
  assertActive(signal);
  const requestDeadline = performance.now() + requestMs;
  const timeout = AbortSignal.timeout(requestMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  // 超时取消真实请求，并等待 HTTP transport 完成清理后再返回诊断。
  try {
    const value = await readBuildInfo(url, combined, config.limits.maxOutputBytes, http, headers);
    assertActive(signal);
    if (performance.now() >= requestDeadline) throw new ReleaseError('VERCEL_API', { reason: 'REQUEST_TIMEOUT' });
    timeout.throwIfAborted();
    return value;
  } catch (error) {
    assertActive(signal);
    if (timeout.aborted) throw new ReleaseError('VERCEL_API', { reason: 'REQUEST_TIMEOUT' });
    throw error;
  }
}
/** 默认和 custom 在装配时显式选择；默认请求不会回退到 CLI 或 custom 路径。 */
export function createPrebuiltTransport(execution: Execution, config: ReleaseConfig, writing: boolean, http?: NodeHttpTransportOptions,
  supplied?: ReleaseTransport, candidateMarkerHeaders?: CandidateMarkerHeaders, apiHttp?: NodeHttpTransportOptions): PrebuiltAccess {
  if (supplied) return { transport: supplied,
    apiRead: (path, signal, deadline) => request(combined => supplied.api(path, combined), requestLimit(config, deadline), signal),
    aliasRead: (adapter, hostname, signal, deadline) => request(combined => adapter.read(hostname, combined), requestLimit(config, deadline), signal) };
  if (!process.env.VERCEL_TOKEN) throw new ReleaseError('AUTH_REQUIRED', { reason: 'PREBUILT_TOKEN_REQUIRED' });
  const observe = execution.observeRequest.bind(execution);
  let versionAlias: VersionAliasTransport | undefined;
  if (config.delivery?.versionAlias) versionAlias = { read: (hostname, signal) => nativeAliasRead(observe, config, hostname, signal, undefined, apiHttp),
    ...(writing ? { assign: (id: string, hostname: string, signal: AbortSignal) => assignPrebuiltVersionAliasOnce(config, id, hostname, signal, apiHttp) } : {}) };
  const transport: ReleaseTransport = {
    api: (path, signal) => nativeApiRead(observe, config, path, signal, undefined, apiHttp),
    buildInfo: (url, signal) => readBuildInfo(url, signal, config.limits.maxOutputBytes, http),
    promote: (id, signal) => promotePrebuiltOnce(config, id, signal, apiHttp), ...(versionAlias ? { versionAlias } : {}) };
  const reads = (read: RequestObserver): PrebuiltAccess => ({
    transport, apiRead: (path, signal, deadline) => nativeApiRead(read, config, path, signal, deadline, apiHttp),
    publicBuildInfo: (url, signal, timeoutMs) => readNativeBuildInfo(config, url, signal, timeoutMs, http),
    ...(candidateMarkerHeaders ? { candidateMarker: (url, candidate, signal, deadline) =>
      readCandidateMarker(config, url, candidate, candidateMarkerHeaders, http, signal, deadline) } : {}),
    aliasRead: (_adapter, hostname, signal, deadline) => nativeAliasRead(read, config, hostname, signal, deadline, apiHttp),
  });
  return { ...reads(observe), observe: (signal, deadline, operation) =>
    nativeRead(observe, config, combined => operation(reads(request => request(combined)), combined), signal, deadline) };
}
const failedDeploymentStates = ['ERROR', 'CANCELED', 'CANCELLED'];

/** 保留已核对候选的当次失败观察，供只读 status 返回原收据和新诊断。 */
export class PrebuiltStatusFailure extends ReleaseError {
  constructor(readonly deployment: ReleaseDeployment, blockCode: unknown) {
    super('DEPLOYMENT_FAILED', { deploymentId: deployment.id, state: deployment.state, observedAt: new Date().toISOString(),
      ...(blockCode === 'TEAM_ACCESS_REQUIRED' || blockCode === 'COMMIT_AUTHOR_REQUIRED' ? { providerBlockCode: blockCode } : {}) });
  }
}

export class PrebuiltVerification {
  constructor(readonly config: ReleaseConfig, private readonly access: PrebuiltAccess, readonly signal?: AbortSignal) {}
  get transport(): ReleaseTransport { return this.access.transport; }
  private observe<T>(deadline: number | undefined, operation: (read: PrebuiltVerification) => Promise<T>): Promise<T> {
    if (!this.access.observe) return operation(this);
    return this.access.observe(this.signal, deadline, (access, signal) => operation(new PrebuiltVerification(this.config, access, signal)));
  }
  // 连续的只读核验共用本地关闭与预算边界，各次远端读取仍按原有期限执行。
  observeReads<T>(operation: (read: PrebuiltVerification) => Promise<T>): Promise<T> {
    return this.observe(undefined, operation);
  }
  private requestMs(deadline?: number): number {
    return requestLimit(this.config, deadline);
  }
  private async pause(remaining: number): Promise<void> {
    try { await delay(Math.min(this.config.limits.pollMs, remaining), undefined, this.signal ? { signal: this.signal } : {}); }
    catch (error) { assertActive(this.signal); throw error; }
  }
  api(path: string, deadline?: number): Promise<unknown> {
    return this.access.apiRead(`${path}${path.includes('?') ? '&' : '?'}teamId=${encodeURIComponent(this.config.vercel.teamId)}`, this.signal, deadline);
  }
  readVersionAlias(adapter: VersionAliasTransport, hostname: string, deadline?: number): Promise<VersionAliasBinding | undefined> {
    return this.access.aliasRead(adapter, hostname, this.signal, deadline);
  }
  async project(deadline?: number, allowPending = false): Promise<Record<string, unknown>> {
    // Vercel 只在显式请求 rollbackInfo 时返回实际的推广或回滚任务状态。
    const project = record(await this.api(`/v9/projects/${encodeURIComponent(this.config.vercel.projectId)}?rollbackInfo=true`, deadline));
    if (project.id !== this.config.vercel.projectId || project.accountId !== this.config.vercel.teamId || project.link != null) {
      throw new ReleaseError('DEPLOYMENT_SOURCE', { reason: 'PREBUILT_PROJECT' });
    }
    if (project.rollingRelease) throw new ReleaseError('SOURCE_UNSUPPORTED', { reason: 'ROLLING_RELEASE_UNSUPPORTED' });
    if (project.rootDirectory != null && !['', '.'].includes(String(project.rootDirectory))) {
      throw new ReleaseError('SOURCE_UNSUPPORTED', { reason: 'PREBUILT_PROJECT_ROOT' });
    }
    if (!allowPending && ['pending', 'in-progress'].includes(String(record(project.lastAliasRequest).jobStatus))) {
      throw new ReleaseError('RECOVERY_REQUIRED', { reason: 'PROMOTION_IN_PROGRESS' });
    }
    return project;
  }
  async candidate(state: PrebuiltReleaseState, deadline?: number, purpose?: 'status'): Promise<ReleaseDeployment> {
    const id = candidateId(state.deploymentId), value = record(await this.api(`/v13/deployments/${id}`, deadline));
    if (value.id !== id || value.projectId !== this.config.vercel.projectId || value.ownerId !== this.config.vercel.teamId
      || value.target !== 'production' || value.source !== 'cli') throw new ReleaseError('DEPLOYMENT_SOURCE', { reason: 'PREBUILT_CANDIDATE' });
    const origin = candidateOrigin(value.url);
    if (state.deploymentUrl && origin !== state.deploymentUrl) throw new ReleaseError('DEPLOYMENT_SOURCE', { reason: 'CANDIDATE_URL_CHANGED' });
    const readyState = value.readyState;
    const deployment = { id, sha: state.sourceSha, projectId: this.config.vercel.projectId, state: String(readyState), url: origin };
    if (purpose === 'status' && typeof readyState === 'string' && (readyState === 'BLOCKED' || failedDeploymentStates.includes(readyState))) {
      throw new PrebuiltStatusFailure(deployment, readyState === 'BLOCKED' ? record(value.seatBlock).blockCode : undefined);
    }
    return deployment;
  }
  async marker(state: PrebuiltReleaseState, origin: string, deadline?: number): Promise<void> {
    await this.assertMarker(state, origin, url => request(signal => this.transport.buildInfo(url, signal), this.requestMs(deadline), this.signal));
  }
  private readPublicBuildInfo(url: string, timeoutMs: number): Promise<unknown> {
    return this.access.publicBuildInfo?.(url, this.signal, timeoutMs)
      ?? request(signal => this.transport.buildInfo(url, signal), timeoutMs, this.signal);
  }
  private markerUrl(state: PrebuiltReleaseState, origin: string): string {
    const url = new URL(prebuiltMarkerPath, origin); url.searchParams.set('artifact', state.artifactSha256);
    return url.href;
  }
  private async assertMarker(state: PrebuiltReleaseState, origin: string, read: (url: string) => Promise<unknown>): Promise<void> {
    const value = await read(this.markerUrl(state, origin));
    if (!matchesPrebuiltMarker(value, state)) throw new ReleaseError('ARTIFACT_CHANGED', { reason: 'REMOTE_MARKER' });
  }
  private async readyMarker(state: PrebuiltReleaseState, deployment: ReleaseDeployment, deadline: number): Promise<void> {
    const read = this.access.candidateMarker, origin = deployment.url;
    if (!read) return this.marker(state, origin, deadline);
    if (origin !== state.deploymentUrl || origin === new URL(this.config.vercel.productionUrl).origin
      || origin === versionAliasOrigin(this.config, state.sourceSha)) throw new ReleaseError('AUTH_REQUIRED', { reason: 'CANDIDATE_MARKER_ORIGIN' });
    const candidate = { deploymentId: deployment.id, origin, projectId: this.config.vercel.projectId, teamId: this.config.vercel.teamId };
    await this.assertMarker(state, origin, url => read(url, candidate, this.signal, deadline));
  }
  async ready(state: PrebuiltReleaseState, purpose?: 'status', deadline = Date.now() + this.config.limits.deploymentMs): Promise<ReleaseDeployment> {
    return this.observe(deadline, async read => {
      const result = await read.pollReady(state, deadline, purpose);
      deploymentTimeRemaining(deadline);
      return result;
    });
  }
  private async pollReady(state: PrebuiltReleaseState, deadline: number, purpose?: 'status'): Promise<ReleaseDeployment> {
    do {
      assertActive(this.signal); const result = await this.candidate(state, deadline, purpose);
      if (result.state === 'READY') { await this.readyMarker(state, result, deadline); return result; }
      if (failedDeploymentStates.includes(result.state)) throw new ReleaseError('DEPLOYMENT_FAILED', { deploymentId: result.id, state: result.state });
      const remaining = deadline - Date.now(); if (remaining <= 0) break;
      await this.pause(remaining);
    } while (Date.now() < deadline);
    throw new ReleaseError('DEPLOYMENT_TIMEOUT');
  }
  async promotion(state: PrebuiltReleaseState, deadline?: number): Promise<'succeeded' | 'failed' | 'pending'> {
    const project = await this.project(deadline, true), job = record(project.lastAliasRequest);
    return job.toDeploymentId === state.deploymentId && job.type === 'promote' && ['succeeded', 'failed'].includes(String(job.jobStatus))
      ? job.jobStatus as 'succeeded' | 'failed' : 'pending';
  }
  private async productionAlias(deadline?: number): Promise<Record<string, unknown>> {
    const host = new URL(this.config.vercel.productionUrl).hostname;
    const alias = record(await this.api(`/v4/aliases/${encodeURIComponent(host)}`, deadline));
    if (alias.alias !== host || alias.projectId !== this.config.vercel.projectId) throw new ReleaseError('ALIAS_MISMATCH');
    return alias;
  }
  async stagedPredecessor(): Promise<string> {
    const deadline = Date.now() + this.config.limits.deploymentMs;
    return this.observe(deadline, read => read.readStagedPredecessor(deadline));
  }
  private async readStagedPredecessor(deadline: number): Promise<string> {
    const project = await this.project(deadline);
    if (record(project.ssoProtection).deploymentType !== 'all_except_custom_domains')
      throw new ReleaseError('AUTH_REQUIRED', { reason: 'STAGED_CANDIDATE_PROTECTION' });
    return candidateId((await this.productionAlias(deadline)).deploymentId);
  }
  async assertStagedPredecessor(state: PrebuiltReleaseState, captureMarker = false): Promise<PrebuiltMarkerIdentity | undefined> {
    const predecessor = state.stagedPredecessorId;
    if (!predecessor) return;
    const deadline = Date.now() + this.config.limits.deploymentMs;
    return this.observe(deadline, async read => {
      if (await read.readStagedPredecessor(deadline) !== predecessor || state.deploymentId === predecessor)
        throw new ReleaseError('RECOVERY_REQUIRED', { reason: 'STAGED_PRODUCTION_CHANGED' });
      const marker = captureMarker ? await read.capturePredecessorMarker(state, predecessor, deadline) : undefined;
      deploymentTimeRemaining(deadline);
      return marker;
    });
  }
  private async capturePredecessorMarker(state: PrebuiltReleaseState, predecessor: string, deadline: number): Promise<PrebuiltMarkerIdentity | undefined> {
    // 使用独立查询参数，避免在切流前读取候选标记的 URL。
    const url = new URL(prebuiltMarkerPath, this.config.vercel.productionUrl); url.searchParams.set('predecessor', predecessor);
    const timeout = Math.min(this.requestMs(deadline), predecessorMarkerRequestMs);
    try {
      const previous = parsePrebuiltMarker(await this.readPublicBuildInfo(url.href, timeout));
      if (previous?.sourceSha !== state.sourceSha) return previous;
    } catch {
      // 旧站可能还没有标记。采集失败时，切流仍执行原有的严格验证。
      assertActive(this.signal);
    }
  }
  async alias(state: PrebuiltReleaseState, deadline = Date.now() + this.config.limits.deploymentMs): Promise<void> {
    await this.observe(deadline, async read => {
      await read.confirmAlias(state, deadline);
      deploymentTimeRemaining(deadline);
    });
  }
  private async confirmAlias(state: PrebuiltReleaseState, deadline: number, previous?: PrebuiltMarkerIdentity): Promise<ReleaseError | undefined> {
    const promotion = await this.promotion(state, deadline);
    if (promotion === 'failed') throw new ReleaseError('DEPLOYMENT_FAILED', { reason: 'PROMOTION_FAILED' });
    if (promotion !== 'succeeded') throw new ReleaseError('ALIAS_MISMATCH', { reason: 'PROMOTION_NOT_COMPLETE' });
    if ((await this.productionAlias(deadline)).deploymentId !== state.deploymentId) throw new ReleaseError('ALIAS_MISMATCH');
    const read = (url: string) => previous ? this.readPublicBuildInfo(url, this.requestMs(deadline))
      : request(signal => this.transport.buildInfo(url, signal), this.requestMs(deadline), this.signal);
    const marker = await read(this.markerUrl(state, this.config.vercel.productionUrl));
    if (!matchesPrebuiltMarker(marker, state)) {
      const changed = new ReleaseError('ARTIFACT_CHANGED', { reason: 'REMOTE_MARKER' });
      if (previous && matchesPrebuiltMarker(marker, previous)) return changed;
      throw changed;
    }
    const url = new URL(this.config.buildInfo.path, this.config.vercel.productionUrl); url.searchParams.set('revision', state.sourceSha);
    const revision = record(await read(url.href))[this.config.buildInfo.revisionField];
    if (revision !== state.sourceSha) {
      const mismatch = new ReleaseError('BUILD_REVISION');
      if (previous && revision === previous.sourceSha) return mismatch;
      throw mismatch;
    }
  }
  async waitAlias(state: PrebuiltReleaseState, previous?: PrebuiltMarkerIdentity): Promise<void> {
    const deadline = Date.now() + this.config.limits.deploymentMs;
    try { await this.observe(deadline, read => read.pollAlias(state, deadline, previous)); }
    catch (error) {
      if (error instanceof ReleaseError && error.code === 'DEPLOYMENT_TIMEOUT') throw new ReleaseError('ALIAS_MISMATCH');
      throw error;
    }
  }
  private async pollAlias(state: PrebuiltReleaseState, deadline: number, previous?: PrebuiltMarkerIdentity): Promise<void> {
    let propagationDeadline: number | undefined, stale: ReleaseError | undefined;
    do {
      try {
        const limit = propagationDeadline ?? deadline;
        const mismatch = await this.confirmAlias(state, limit, previous);
        deploymentTimeRemaining(limit);
        if (!mismatch) return;
        stale = mismatch;
        propagationDeadline ??= Math.min(deadline, Date.now() + productionPropagationMs);
      } catch (error) {
        assertActive(this.signal);
        if (error instanceof ReleaseError && error.code === 'DEPLOYMENT_TIMEOUT') break;
        if (stale || !(error instanceof ReleaseError) || error.code !== 'ALIAS_MISMATCH') throw error;
      }
      const remaining = (propagationDeadline ?? deadline) - Date.now(); if (remaining <= 0) break;
      await this.pause(remaining);
    } while (Date.now() < (propagationDeadline ?? deadline));
    throw stale ?? new ReleaseError('ALIAS_MISMATCH');
  }
}
