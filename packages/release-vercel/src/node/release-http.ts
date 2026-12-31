import { setTimeout as delay } from 'node:timers/promises';
import { ByteStreamError, type ByteCleanup } from '@openge/forge-byte-stream';
import { HttpTransportError } from '@openge/forge-http-transport';
import { createNodeHttpTransport, type HttpTransport, type NodeHttpTransportOptions } from '@openge/forge-http-transport/node';
import { ReleaseError } from './errors.js';

export function cleanupDetails(cleanup?: ByteCleanup) {
  if (!cleanup || (cleanup.close.status !== 'unverified' && cleanup.release.status !== 'failed')) return {};
  return { bodyClose: cleanup.close.status, readerRelease: cleanup.release.status };
}

// Failed proxy connections are retired by the transport before fetch rejects.
// Keep a single operation deadline and never retry after receiving headers.
export async function fetchReleaseResponse(client: HttpTransport, url: URL | string, init: RequestInit): Promise<Response> {
  const waits = [250, 1000];
  for (let attempt = 0; ; attempt++) {
    init.signal?.throwIfAborted();
    try { return await client.fetch(url, init); }
    catch (error) {
      const wait = waits[attempt];
      if (wait === undefined || init.method !== 'GET' || init.body != null || !init.signal || init.signal.aborted
        || !(error instanceof HttpTransportError) || !error.classification.retryable
        || client.describeRoute(url).route !== 'proxy') throw error;
      await delay(wait, undefined, { signal: init.signal });
    }
  }
}

/** 每次请求独占一个客户端。保留首个失败，只公开清理状态，不输出底层异常中的请求信息。 */
export async function withReleaseHttp<T>(options: NodeHttpTransportOptions, code: 'BUILD_INFO' | 'VERCEL_API',
  run: (client: HttpTransport) => Promise<T>): Promise<T> {
  const client = createNodeHttpTransport(options);
  let outcome: { value: T } | { error: unknown };
  try {
    outcome = { value: await run(client) };
  } catch (error) { outcome = { error }; }
  let closed = true;
  try { await client.close(); }
  catch { closed = false; }
  if ('value' in outcome && closed) return outcome.value;

  const error = 'error' in outcome ? outcome.error : undefined;
  const transport = closed ? {} : { transportClose: 'unverified' };
  if (error instanceof ByteStreamError) {
    throw new ReleaseError(code, {
      reason: error.code === 'LIMIT_EXCEEDED' ? 'OUTPUT_LIMIT' : 'REQUEST_UNCONFIRMED',
      ...cleanupDetails(error.cleanup),
      ...transport,
    });
  }
  if (closed) throw error;
  if (error instanceof ReleaseError) throw new ReleaseError(error.code, { ...error.details, ...transport });
  throw new ReleaseError(code, { reason: 'REQUEST_UNCONFIRMED', ...transport });
}
