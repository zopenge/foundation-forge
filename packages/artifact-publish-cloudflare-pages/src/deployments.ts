import { PagesError } from './contracts.js';
import type { PagesDeployment, PagesDeploymentIdentity, PagesDeploymentObservation,
  PagesDeploymentSubmission, PagesLimits, PagesProject } from './contracts.js';
import type { createPagesHttp } from './pages-http.js';
import { assetKeyPattern, checkAssetPath, checkIdentity, deploymentIdPattern, encoder, object } from './validation.js';

const pageSize = 25;
const decode = new TextDecoder('utf-8', { fatal: true });
const deploymentMetadata = (row: Record<string, unknown> | undefined) =>
  object(object(row?.deployment_trigger)?.metadata);

function immutableOrigin(value: unknown, project: PagesProject, id: string): string {
  if (typeof value !== 'string') throw new PagesError('DEPLOYMENT_MISMATCH');
  let url: URL;
  try { url = new URL(value); }
  catch { throw new PagesError('DEPLOYMENT_MISMATCH'); }
  if (url.origin !== 'https://' + id.slice(0, 8) + '.' + project.subdomain || url.pathname !== '/'
    || url.search || url.hash || url.username || url.password || (url.href !== value && url.href !== value + '/')) {
    throw new PagesError('DEPLOYMENT_MISMATCH');
  }
  return url.origin;
}

function acceptedReference(input: unknown, project: PagesProject, identity: PagesDeploymentIdentity, branch: string): string {
  const value = object(input);
  const id = value?.id;
  if (!value || typeof id !== 'string' || !deploymentIdPattern.test(id)) throw new PagesError('DEPLOYMENT_MISMATCH');
  const fields = { project_name: project.name, environment: identity.environment, uses_functions: false,
    is_skipped: false, short_id: id.slice(0, 8) };
  const metadata = deploymentMetadata(value);
  const expected = { branch, commit_hash: identity.publicationId, commit_dirty: false };
  if (Object.entries(fields).some(([name, field]) => Object.hasOwn(value, name) && value[name] !== field)
    || (metadata && Object.entries(expected).some(([name, field]) => Object.hasOwn(metadata, name) && metadata[name] !== field))) {
    throw new PagesError('DEPLOYMENT_MISMATCH');
  }
  if (Object.hasOwn(value, 'url')) immutableOrigin(value.url, project, id);
  return id;
}

function parseDeployment(input: unknown, project: PagesProject, identity: PagesDeploymentIdentity,
  expectedId?: string): PagesDeployment {
  const value = object(input);
  const metadata = deploymentMetadata(value);
  const id = value?.id;
  if (!value || typeof id !== 'string' || !deploymentIdPattern.test(id) || (expectedId !== undefined && expectedId !== id)
    || value.project_name !== project.name || value.environment !== identity.environment || value.uses_functions !== false
    || value.is_skipped !== false || value.short_id !== id.slice(0, 8) || metadata?.commit_hash !== identity.publicationId
    || metadata.commit_dirty !== false || (identity.environment === 'preview' && metadata.branch !== identity.branch)) {
    throw new PagesError('DEPLOYMENT_MISMATCH');
  }
  const origin = immutableOrigin(value.url, project, id);
  const stage = object(value.latest_stage);
  if (stage?.status === 'failure' || stage?.status === 'canceled') return { state: 'failed', id, origin };
  if (stage?.name === 'deploy' && stage.status === 'success') return { state: 'succeeded', id, origin };
  if ((stage?.name === 'queued' || stage?.name === 'initialize' || stage?.name === 'deploy')
    && (stage.status === 'idle' || stage.status === 'active' || stage.status === 'success')) {
    return { state: 'pending', id, origin };
  }
  throw new PagesError('DEPLOYMENT_MISMATCH');
}

function checkSubmission({ manifest, headers }: PagesDeploymentSubmission, limits: PagesLimits): void {
  if (typeof manifest !== 'string' || manifest.length > limits.maxManifestBytes
    || encoder.encode(manifest).length > limits.maxManifestBytes || !(headers instanceof Uint8Array)
    || headers.byteLength > limits.maxHeaderBytes) throw new PagesError('ASSET_LIMIT');
  let entries: Record<string, unknown> | undefined;
  try {
    entries = object(JSON.parse(manifest));
    // Cloudflare 接收 UTF-8 文本控制文件。
    decode.decode(headers);
  } catch (cause) { throw new PagesError('INPUT_INVALID', undefined, cause); }
  if (!entries || Object.keys(entries).length > limits.maxFiles) throw new PagesError('INPUT_INVALID');
  for (const [path, key] of Object.entries(entries)) {
    if (!path.startsWith('/') || typeof key !== 'string' || !assetKeyPattern.test(key)) throw new PagesError('INPUT_INVALID');
    checkAssetPath(path.slice(1));
  }
}

function readPage(value: Record<string, unknown> | undefined, page: number, limits: PagesLimits,
  previous: { readonly total: number; readonly pages: number } | undefined) {
  const rows: unknown = value?.result;
  const info = object(value?.result_info);
  const total = info?.total_count, pages = info?.total_pages;
  if (!Array.isArray(rows) || !info || info.page !== page || info.per_page !== pageSize || info.count !== rows.length
    || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || typeof pages !== 'number'
    || (pages !== Math.ceil(total / pageSize) && !(total === 0 && pages === 1)) || pages > limits.maxObservationPages
    || (previous && (previous.total !== total || previous.pages !== pages))
    || rows.length !== Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize))) throw new PagesError('INVENTORY_INCOMPLETE');
  const entries: unknown[] = rows;
  return { entries, total, pages };
}

export function createDeploymentCommands(http: ReturnType<typeof createPagesHttp>, projectPath: string,
  projectName: string, limits: PagesLimits) {
  let project: PagesProject | undefined;
  let createAttempted = false;
  async function getProject(signal: AbortSignal): Promise<PagesProject> {
    if (project) return project;
    const selected = await http.request({ path: projectPath, method: 'GET' }, signal, ({ result } = {}) => {
      const value = object(result);
      if (value?.name !== projectName || value.source || typeof value.production_branch !== 'string' ||
        !value.production_branch || value.production_branch.length > 256) throw new PagesError('DIRECT_UPLOAD_REQUIRED');
      if (typeof value.subdomain !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev$/u.test(value.subdomain)) {
        throw new PagesError('DEPLOYMENT_MISMATCH');
      }
      return Object.freeze({ name: projectName, productionBranch: value.production_branch, subdomain: value.subdomain });
    });
    project = selected;
    return selected;
  }

  async function submit(submission: PagesDeploymentSubmission, signal: AbortSignal): Promise<string> {
    if (createAttempted) throw new PagesError('CREATE_ALREADY_ATTEMPTED');
    const identity = checkIdentity(submission.identity);
    checkSubmission(submission, limits);
    const { manifest } = submission;
    const headers = new Blob([new Uint8Array(submission.headers)], { type: 'text/plain' });
    const currentProject = await getProject(signal);
    const { productionBranch } = currentProject;
    const branch = identity.environment === 'production' ? productionBranch : identity.branch;
    if (identity.environment === 'preview' && branch === productionBranch) throw new PagesError('BRANCH_MISMATCH');
    const form = new FormData();
    form.set('manifest', manifest);
    form.set('branch', branch);
    form.set('commit_hash', identity.publicationId);
    form.set('commit_dirty', 'false');
    form.set('_headers', headers, '_headers');
    createAttempted = true;
    return http.request({ path: projectPath + '/deployments', method: 'POST', body: form }, signal,
      envelope => acceptedReference(envelope?.result, currentProject, identity, branch));
  }

  async function observe(input: PagesDeploymentIdentity, reference: string | undefined, signal: AbortSignal): Promise<PagesDeploymentObservation> {
    const identity = checkIdentity(input);
    const currentProject = await getProject(signal);
    if (reference !== undefined) {
      if (typeof reference !== 'string' || !deploymentIdPattern.test(reference)) throw new PagesError('INPUT_INVALID');
      const path = projectPath + '/deployments/' + reference;
      return http.request({ path, method: 'GET', allowMissing: true }, signal, envelope =>
        envelope === undefined ? { state: 'pending', id: reference }
          : parseDeployment(envelope.result, currentProject, identity, reference));
    }
    const seen = new Set<string>();
    let previous: { readonly total: number; readonly pages: number } | undefined;
    let candidate: PagesDeployment | undefined;
    for (let page = 1; page <= limits.maxObservationPages; page += 1) {
      const path = projectPath + '/deployments?env=' + identity.environment + '&page=' + page + '&per_page=' + pageSize;
      const result = await http.request({ path, method: 'GET' }, signal, envelope => {
        const current = readPage(envelope, page, limits, previous);
        for (const entry of current.entries) {
          const row = object(entry);
          const metadata = deploymentMetadata(row);
          const id = row?.id;
          if (!row || typeof id !== 'string' || !deploymentIdPattern.test(id) || seen.has(id)
            || typeof metadata?.commit_hash !== 'string' || (identity.environment === 'preview' && typeof metadata.branch !== 'string')) {
            throw new PagesError('INVENTORY_INCOMPLETE');
          }
          if (row.project_name !== projectName || row.environment !== identity.environment) throw new PagesError('DEPLOYMENT_MISMATCH');
          seen.add(id);
          const exactId = metadata.commit_hash === identity.publicationId;
          if (identity.environment === 'preview' && exactId !== (metadata.branch === identity.branch)) {
            throw new PagesError('DEPLOYMENT_AMBIGUOUS');
          }
          if (exactId) {
            if (candidate) throw new PagesError('DEPLOYMENT_AMBIGUOUS');
            candidate = parseDeployment(row, currentProject, identity);
          }
        }
        return { total: current.total, pages: current.pages };
      });
      previous = result;
      if (page >= result.pages) {
        if (seen.size !== result.total) throw new PagesError('INVENTORY_INCOMPLETE');
        return candidate ?? { state: 'absent' };
      }
    }
    throw new PagesError('INVENTORY_INCOMPLETE');
  }
  return { getProject, submit, observe };
}
