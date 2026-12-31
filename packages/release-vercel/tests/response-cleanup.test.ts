import { afterEach, expect, it, vi } from 'vitest';
import { HttpTransportError } from '@openge/forge-http-transport';
import { readBuildInfo } from '../src/node/build-info-http.js';
import { prebuiltApiOnce } from '../src/node/prebuilt-http.js';
import { prebuiltConfiguration } from './helpers/prebuilt-configuration.js';

const client = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>(), close: vi.fn<() => Promise<void>>(), describeRoute: vi.fn() }));
vi.mock('@openge/forge-http-transport/node', () => ({ createNodeHttpTransport: () => client }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

it('limits an unavailable proxy to three attempts and honors cancellation during backoff', async () => {
  client.describeRoute.mockReturnValue({ route: 'proxy' });
  const failure = new HttpTransportError('proxy-connect');
  client.fetch.mockRejectedValue(failure);
  const read = (signal: AbortSignal) => readBuildInfo('https://example.test/info', signal, 1024, { route: 'proxy' });
  await expect(read(new AbortController().signal)).rejects.toBe(failure);
  expect(client.fetch).toHaveBeenCalledTimes(3);
  const stop = new AbortController();
  const pending = read(stop.signal);
  await vi.waitFor(() => expect(client.describeRoute).toHaveBeenCalledTimes(3));
  stop.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(client.fetch).toHaveBeenCalledTimes(4);
  expect(client.close).toHaveBeenCalledTimes(2);
});

it('preserves the first direct, certificate, proxy authentication and response-body failures', async () => {
  const read = () => readBuildInfo('https://example.test/info', new AbortController().signal, 1024, { route: 'proxy' });
  client.describeRoute.mockReturnValue({ route: 'direct', bypassed: true });
  client.fetch.mockRejectedValueOnce(new HttpTransportError('connection'));
  await expect(read()).rejects.toMatchObject({ classification: { category: 'connection' } });
  client.describeRoute.mockReturnValue({ route: 'proxy' });
  for (const reason of ['certificate', 'tls', 'proxy-auth'] as const) {
    const error = new HttpTransportError(reason);
    client.fetch.mockRejectedValueOnce(error);
    await expect(read()).rejects.toBe(error);
  }
  client.fetch.mockResolvedValueOnce(new Response('incomplete'));
  await expect(read()).rejects.toMatchObject({ details: { reason: 'INVALID_JSON' } });
  expect(client.fetch).toHaveBeenCalledTimes(5);
  expect(client.close).toHaveBeenCalledTimes(5);
});

const request = (code: 'BUILD_INFO' | 'VERCEL_API', signal: AbortSignal, maxBytes = 1) => {
  if (code === 'BUILD_INFO') return readBuildInfo('https://example.test/info', signal, maxBytes);
  vi.stubEnv('VERCEL_TOKEN', 'fixture-token');
  const config = prebuiltConfiguration();
  return prebuiltApiOnce({ ...config, limits: { ...config.limits, maxOutputBytes: maxBytes } },
    '/fixture', 'GET', '', signal, { http: { route: 'direct' } });
};

it.each(['BUILD_INFO', 'VERCEL_API'] as const)('keeps %s overflow and releases the lock even when both cleanups fail', async code => {
  const cancel = vi.fn(async () => { throw new Error('private stream error'); });
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(Uint8Array.of(1, 2)); },
    cancel,
  });
  client.fetch.mockResolvedValue(new Response(body));
  client.close.mockRejectedValue(new Error('private transport error'));
  await expect(request(code, new AbortController().signal)).rejects.toMatchObject({
    code, details: { reason: 'OUTPUT_LIMIT', bodyClose: 'unverified', readerRelease: 'released', transportClose: 'unverified' },
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  expect(client.close).toHaveBeenCalledOnce();
});

it.each(['BUILD_INFO', 'VERCEL_API'] as const)('does not send a pre-cancelled %s request', async code => {
  await expect(request(code, AbortSignal.abort())).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(client.fetch).not.toHaveBeenCalled();
});

it('closes a rejected response without replacing its HTTP status', async () => {
  const cancel = vi.fn(async () => { throw new Error('cancel failed'); });
  const body = new ReadableStream<Uint8Array>({ cancel });
  client.fetch.mockResolvedValue(new Response(body, { status: 400 }));
  await expect(request('BUILD_INFO', new AbortController().signal)).rejects.toMatchObject({
    code: 'BUILD_INFO', details: { status: 400, bodyClose: 'unverified', readerRelease: 'released' },
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

it('reports unconfirmed closure on a valid response and preserves an earlier parsing failure', async () => {
  const signal = new AbortController().signal;
  client.close.mockRejectedValue(new Error('private transport error'));
  client.fetch.mockResolvedValueOnce(new Response('0')).mockResolvedValueOnce(new Response('?'));
  await expect(request('BUILD_INFO', signal)).rejects.toMatchObject({
    code: 'BUILD_INFO', details: { reason: 'REQUEST_UNCONFIRMED', transportClose: 'unverified' },
  });
  await expect(request('BUILD_INFO', signal)).rejects.toMatchObject({
    code: 'BUILD_INFO', details: { reason: 'INVALID_JSON', transportClose: 'unverified' },
  });
});

it('accepts exactly the limit and distinguishes missing bodies', async () => {
  const signal = new AbortController().signal;
  client.fetch.mockResolvedValueOnce(new Response('{}')).mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null));
  await expect(request('BUILD_INFO', signal, 2)).resolves.toEqual({});
  await expect(request('BUILD_INFO', signal)).rejects.toMatchObject({ code: 'BUILD_INFO', details: { status: 204 } });
  await expect(request('VERCEL_API', signal)).resolves.toEqual({ status: 200, body: Buffer.alloc(0) });
  expect(client.close).toHaveBeenCalledTimes(3);
});
