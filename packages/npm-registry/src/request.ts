import { ByteStreamError, closeByteSource, fromReadableStream, type ByteCleanup } from '@openge/forge-byte-stream';
import type { NpmRegistryRequest, NpmRegistryUnknown } from './contracts.js';

function cleanupFailed(cleanup?: ByteCleanup): boolean {
  return cleanup?.close.status === 'unverified' || cleanup?.release.status === 'failed';
}

export function readFailure(error: unknown): NpmRegistryUnknown {
  const failure = error instanceof ByteStreamError ? error : undefined;
  const code = failure?.code;
  return {
    status: 'unknown',
    code: code === 'ABORTED' || code === 'LIMIT_EXCEEDED' ? code : 'READ_FAILED',
    ...(cleanupFailed(failure?.cleanup) && { cleanup: 'unverified' }),
  };
}

type RegistryResponse = { readonly status: 'ok'; readonly body: ReadableStream<Uint8Array> } | NpmRegistryUnknown;

export async function request(
  { fetch, signal }: NpmRegistryRequest, url: string, accept: string,
): Promise<RegistryResponse> {
  if (signal?.aborted) return { status: 'unknown', code: 'ABORTED' };
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET', credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer',
      cache: 'no-store', headers: { accept }, ...(signal && { signal }),
    });
  } catch {
    return { status: 'unknown', code: signal?.aborted ? 'ABORTED' : 'REQUEST_FAILED' };
  }
  const { body, status: httpStatus } = response;
  const redirected = response.redirected || response.type === 'opaqueredirect' ||
    (httpStatus >= 300 && httpStatus < 400) || (response.url !== '' && response.url !== url);
  if (!signal?.aborted && !redirected && httpStatus === 200 && body) return { status: 'ok', body };
  if (body && cleanupFailed(await closeByteSource(fromReadableStream(body)))) {
    return { status: 'unknown', code: 'CLEANUP_FAILED', httpStatus, cleanup: 'unverified' };
  }
  if (signal?.aborted) return { status: 'unknown', code: 'ABORTED' };
  if (redirected) return { status: 'unknown', code: 'REDIRECT', httpStatus };
  return { status: 'unknown', code: httpStatus === 200 ? 'MISSING_BODY' : 'HTTP_ERROR', httpStatus };
}
