import { closeByteSource, collectBytes, fromReadableStream } from '@openge/forge-byte-stream';
import type { NodeHttpTransportOptions } from '@openge/forge-http-transport';
import { assertActive, ReleaseError } from './errors.js';
import { cleanupDetails, fetchReleaseResponse, withReleaseHttp } from './release-http.js';

export async function readBuildInfo(url: string, signal: AbortSignal, maxBytes: number,
  options: NodeHttpTransportOptions = { route: 'direct' }, authHeaders?: Headers): Promise<unknown> {
  assertActive(signal);
  const headers = new Headers(authHeaders);
  headers.set('cache-control', 'no-cache'); headers.set('accept', 'application/json');
  return withReleaseHttp(options, 'BUILD_INFO', async client => {
    const response = await fetchReleaseResponse(client, url, { method: 'GET', signal, credentials: 'omit', cache: 'no-store', headers });
    if (!response.ok || !response.body) {
      const cleanup = response.body ? await closeByteSource(fromReadableStream(response.body)) : undefined;
      throw new ReleaseError('BUILD_INFO', { status: response.status, ...cleanupDetails(cleanup) });
    }
    const bytes = await collectBytes(fromReadableStream(response.body), { maxBytes, signal });
    try { return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')) as unknown; }
    catch { throw new ReleaseError('BUILD_INFO', { reason: 'INVALID_JSON' }); }
  });
}
