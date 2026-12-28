import { afterEach, expect, it, vi } from 'vitest';
import { readBuildInfo } from '../src/node/build-info-http.js';
import { prebuiltApiOnce } from '../src/node/prebuilt-http.js';
import { prebuiltConfiguration } from './helpers/prebuilt-configuration.js';

const client = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>(), close: vi.fn<() => Promise<void>>() }));
vi.mock('@openge/forge-http-transport/node', () => ({ createNodeHttpTransport: () => client }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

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
