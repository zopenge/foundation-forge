import { PagesError } from './contracts.js';
import type { PagesDeploymentIdentity, PagesLimits, PagesSessionOptions } from './contracts.js';

const cloudflareOrigin = 'https://api.cloudflare.com';
export const assetKeyPattern = /^[a-f0-9]{32}$/u;
export const deploymentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export const encoder = new TextEncoder();

export function object(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function parseOrigin(value: string, allowLoopback: boolean): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new PagesError('INPUT_INVALID'); }
  if (url.origin !== value || (value !== cloudflareOrigin && !(allowLoopback && url.protocol === 'http:'
      && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')))) throw new PagesError('INPUT_INVALID');
  return value;
}

export function pagesTarget(options: Pick<PagesSessionOptions, 'accountId' | 'projectName' | 'apiOrigin' | 'allowLoopback'>) {
  if (!/^[a-f0-9]{32}$/u.test(options.accountId) || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(options.projectName)) {
    throw new PagesError('INPUT_INVALID');
  }
  return Object.freeze({ provider: 'cloudflare-pages' as const, namespace: options.accountId + '/' + options.projectName,
    endpoint: parseOrigin(options.apiOrigin ?? cloudflareOrigin, options.allowLoopback === true) });
}

const maximums = {
  maxFiles: 20_000, maxFileBytes: 25 * 1024 ** 2, maxTotalBytes: 128 * 1024 ** 2,
  maxBatchBytes: 40 * 1024 ** 2, maxResponseBytes: 2 * 1024 ** 2, maxManifestBytes: 8 * 1024 ** 2,
  maxHeaderBytes: 256 * 1024, maxObservationPages: 20, maxRequests: 20_010, requestTimeoutMilliseconds: 60_000,
} satisfies PagesLimits;

export function checkLimits(input: PagesLimits): PagesLimits {
  const limits = { ...input };
  for (const key of Object.keys(maximums) as (keyof PagesLimits)[]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > maximums[key]) {
      throw new PagesError('INPUT_INVALID');
    }
  }
  return limits;
}

export function checkAssetPath(path: string): void {
  if (typeof path !== 'string' || path.length > 1024 || /[\\:?#%*]/u.test(path)
    || Array.from(path).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    || path.split('/').some(part => !part || part === '.' || part === '..')) throw new PagesError('ASSET_PATH_INVALID');
}

export const maxAssetBytes = maximums.maxFileBytes;

export function checkIdentity(input: PagesDeploymentIdentity): PagesDeploymentIdentity {
  if (!input || typeof input.publicationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(input.publicationId)) {
    throw new PagesError('INPUT_INVALID');
  }
  const { environment, publicationId } = input;
  if (environment === 'production') return { environment, publicationId };
  if (environment === 'preview' && typeof input.branch === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u.test(input.branch)) {
    return { environment, publicationId, branch: input.branch };
  }
  throw new PagesError('INPUT_INVALID');
}
