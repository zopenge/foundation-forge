import { createPagesSession, pagesAssetKey } from '@openge/forge-artifact-publish-cloudflare-pages';

const { AbortController, Buffer, FormData, Headers, Response, TextEncoder, process } = globalThis;
const publicationId = 'b'.repeat(64);
const id = '12345678-1234-1234-1234-123456789abc';
const projectName = 'verified-pages';
const subdomain = 'verified-pages-r28.pages.dev';
const origin = 'https://12345678.' + subdomain;
const token = 'fixture-pages-token-00000000';
const identity = { environment: 'production', publicationId };
const deployment = { id, short_id: id.slice(0, 8), project_name: projectName, url: origin, environment: 'production',
  uses_functions: false, is_skipped: false, latest_stage: { name: 'deploy', status: 'success' },
  deployment_trigger: { metadata: { commit_hash: publicationId, commit_dirty: false } } };
const options = { accountId: 'a'.repeat(32), projectName, token,
  limits: { maxFiles: 2, maxFileBytes: 128, maxTotalBytes: 256, maxBatchBytes: 512, maxResponseBytes: 4096,
    maxManifestBytes: 1024, maxHeaderBytes: 256, maxObservationPages: 2, maxRequests: 10, requestTimeoutMilliseconds: 1000 } };

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function session(fetch, signal) {
  return createPagesSession({ ...options, signal, createTransport: () => ({ fetch, async close() {
    return { status: 'closed', activeRequests: 0 };
  } }) });
}

async function verifyClosed(selected) {
  const receipt = await selected.close({ timeoutMilliseconds: 1000 });
  check(receipt.status === 'closed' && receipt.activeRequests === 0, 'closure');
}

export default {
  async test() {
    check(process === undefined && Buffer === undefined, 'node globals');
    const control = new AbortController();
    const key = pagesAssetKey('index.html', Uint8Array.of(239, 187, 191, 255, 0, 13, 10));
    check(key === '2d416a87f265cbcb5ec8affc66d2abbd', 'provider hash');
    let writes = 0;
    const writer = session(async (url, init) => {
      check(init.redirect === 'manual' && new Headers(init.headers).get('authorization') === 'Bearer ' + token, 'request scope');
      if (!url.endsWith('/deployments')) return Response.json({ success: true, result: { name: projectName, production_branch: 'main', subdomain } });
      writes += 1;
      check(init.method === 'POST' && init.body instanceof FormData && init.body.get('commit_hash') === publicationId, 'bound write');
      return Response.json({ success: true, result: { id } });
    }, control.signal);
    const accepted = await writer.submitDeployment({ identity, manifest: JSON.stringify({ '/index.html': key }),
      headers: new TextEncoder().encode('/*\n') });
    check(accepted === id && writes === 1, 'accepted deployment id');
    await verifyClosed(writer);

    let reads = 0;
    const observer = session(async (url, init) => {
      if (url.endsWith('/' + projectName)) return Response.json({ success: true, result: { name: projectName, production_branch: 'main', subdomain } });
      check(init.method === 'GET' && url.endsWith('/deployments/' + id), 'same deployment observed');
      return ++reads === 1 ? new Response(null, { status: 404 }) : Response.json({ success: true, result: deployment });
    }, control.signal);
    const missing = await observer.observeDeployment(identity, accepted);
    check(missing.state === 'pending' && missing.id === id && missing.origin === undefined, 'accepted 404');
    const observed = await observer.observeDeployment(identity, accepted);
    check(observed.state === 'succeeded' && observed.origin === origin && writes === 1, 'independent observation');
    await verifyClosed(observer);
  },
};
