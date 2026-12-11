import { describe, expect, it, vi } from 'vitest';
import { createPagesSession, pagesAssetKey, preparePagesAsset } from '../src/index.js';

const accountId = 'a'.repeat(32);
const projectName = 'fixture-pages';
const token = 'synthetic-api-token-000000000';
const jwt = 'synthetic-upload-token-00000';
const id = '12345678-1234-1234-1234-123456789abc';
const publicationId = 'b'.repeat(64);
const origin = 'https://12345678.fixture-pages.pages.dev';
const identity = { environment: 'preview', branch: 'candidate-one', publicationId } as const;
const deployment = {
  id, short_id: id.slice(0, 8), project_name: projectName, url: origin, environment: 'preview',
  uses_functions: false, is_skipped: false, latest_stage: { name: 'deploy', status: 'success' },
  deployment_trigger: { metadata: { branch: identity.branch, commit_hash: publicationId, commit_dirty: false } },
};
const project = { name: projectName, production_branch: 'main', subdomain: projectName + '.pages.dev' };
const json = (result: unknown) => Response.json({ success: true, result });
const list = (rows: unknown[], total = rows.length) => Response.json({ success: true, result: rows,
  result_info: { page: 1, per_page: 25, count: rows.length, total_count: total, total_pages: Math.ceil(total / 25) } });
const options = { accountId, projectName, token,
  limits: { maxFiles: 3, maxFileBytes: 8, maxTotalBytes: 24, maxBatchBytes: 125,
    maxResponseBytes: 4096, maxManifestBytes: 4096, maxHeaderBytes: 1024, maxObservationPages: 2, maxRequests: 12,
    requestTimeoutMilliseconds: 1000 } };
const closed = { status: 'closed', activeRequests: 0 } as const;

function session(fetch: typeof globalThis.fetch, close = vi.fn(async () => closed)) {
  const createTransport = vi.fn(() => ({ fetch, close }));
  return { pages: createPagesSession({ ...options, createTransport }), createTransport, close };
}

describe('Pages Direct Upload', () => {
  it('checks the immutable URL against the actual project subdomain, including a provider-assigned suffix', async () => {
    const selected = { ...project, subdomain: 'fixture-pages-x42.pages.dev' };
    const selectedOrigin = 'https://12345678.' + selected.subdomain;
    const observer = session(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(selected))
      .mockResolvedValueOnce(json({ ...deployment, url: selectedOrigin }))).pages;
    await expect(observer.observeDeployment(identity, id)).resolves.toEqual({ state: 'succeeded', id, origin: selectedOrigin });
    expect(await observer.close({ timeoutMilliseconds: 50 })).toEqual(closed);
    const wrong = session(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(selected))
      .mockResolvedValueOnce(json(deployment))).pages;
    await expect(wrong.observeDeployment(identity, id)).rejects.toMatchObject({ code: 'DEPLOYMENT_MISMATCH' });
    expect(await wrong.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('preserves the lazy source receiver and accepts a successful upload envelope without result statistics', async () => {
    class LazyFile {
      readonly path = 'stateful.txt';
      readonly byteLength = 3;
      readonly sha256 = 'a'.repeat(64);
      readonly contentType = 'text/plain';
      readonly #bytes = Uint8Array.of(1, 2, 3);
      async read() { return this.#bytes.slice(); }
    }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ jwt }))
      .mockResolvedValueOnce(Response.json({ success: true, errors: [], messages: [] }))
      .mockResolvedValueOnce(Response.json({ success: true, errors: [], messages: [] }));
    const { pages } = session(fetch);
    await expect(pages.uploadAssets([new LazyFile()])).resolves.toEqual({
      '/stateful.txt': pagesAssetKey('stateful.txt', Uint8Array.of(1, 2, 3)),
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('leaves transport unopened until the first request and hashes protocol bytes', async () => {
    const { pages, createTransport, close } = session(vi.fn());
    expect(pagesAssetKey('fixture/index.html', Uint8Array.of(239, 187, 191, 255, 0, 13, 10)))
      .toBe('2d416a87f265cbcb5ec8affc66d2abbd');
    expect(createTransport).not.toHaveBeenCalled();
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
    expect(close).not.toHaveBeenCalled();
  });

  it('waits for asynchronous authorization and rechecks cancellation before dispatch', async () => {
    const request = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json(project));
    const owner = { fetch: request, close: async () => closed };
    const refusal = Error('fixture authorization refused');
    const denied = Promise.reject(refusal);
    void denied.catch(() => undefined);
    const selected = createPagesSession({ ...options, authorize: () => denied, createTransport: () => owner });
    await expect(selected.project()).rejects.toBe(refusal);
    expect(await selected.close({ timeoutMilliseconds: 50 })).toEqual(closed);
    const controller = new AbortController();
    const cancelled = createPagesSession({ ...options, signal: controller.signal,
      authorize() { controller.abort(); }, createTransport: () => owner });
    await expect(cancelled.project()).rejects.toMatchObject({ code: 'REQUEST_UNCONFIRMED' });
    expect(await cancelled.close({ timeoutMilliseconds: 50 })).toEqual(closed);
    expect(request).not.toHaveBeenCalled();
  });

  it('bounds complete wire batches and flushes each before reading the next asset', async () => {
    const order: string[] = [];
    const { pages } = session(async (url, request) => {
      const path = new URL(String(url)).pathname.split('/').at(-1);
      order.push(String(path));
      const credential = new Headers(request?.headers).get('authorization');
      if (path === 'upload-token') {
        expect(credential).toBe('Bearer ' + token); return json({ jwt });
      }
      expect(credential).toBe('Bearer ' + jwt);
      if (path === 'upload') {
        expect(typeof request?.body).toBe('string');
        expect(new TextEncoder().encode(String(request?.body)).length).toBeLessThanOrEqual(125);
        expect(JSON.parse(String(request?.body))).toHaveLength(1);
        return json({ successful_key_count: 1, unsuccessful_keys: [] });
      }
      expect(path).toBe('upsert-hashes');
      expect(JSON.parse(String(request?.body)).hashes).toHaveLength(2);
      return Response.json({ success: true, errors: [] });
    });
    const files = ['a', 'b'].map((file, i) => ({ path: file + '.txt', contentType: 'text/plain',
      byteLength: 3, sha256: String(i).repeat(64), async read() { order.push(file); return Uint8Array.of(i, 2, 3); } }));
    const manifest = await pages.uploadAssets(files);
    expect(Object.keys(manifest)).toEqual(['/a.txt', '/b.txt']);
    expect(order).toEqual(['a', 'upload-token', 'upload', 'b', 'upload', 'upsert-hashes']);
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('refuses incomplete upload acknowledgements without registering the hash', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json({ jwt }))
      .mockResolvedValueOnce(json({ successful_key_count: 0, unsuccessful_keys: ['failed'] }));
    const { pages } = session(fetch);
    await expect(pages.uploadAsset(preparePagesAsset('a.txt', 'text/plain', Uint8Array.of(1))))
      .rejects.toMatchObject({ code: 'RESPONSE_INVALID' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('acknowledges one create then observes its actual immutable URL, including delayed visibility', async () => {
    const submit = { identity, manifest: '{}', headers: new TextEncoder().encode('/*\n') };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(project)).mockImplementationOnce(async (_url, init) => {
      expect(init?.redirect).toBe('manual');
      expect(init?.method).toBe('POST');
      const form = init?.body;
      expect(form).toBeInstanceOf(FormData);
      if (!(form instanceof FormData)) throw Error('expected a multipart form');
      expect(form.get('commit_hash')).toBe(publicationId);
      expect(form.get('branch')).toBe(identity.branch);
      expect(form.get('commit_dirty')).toBe('false');
      return json({ id });
    });
    const writer = session(fetch).pages;
    await expect(writer.submitDeployment(submit)).resolves.toBe(id);
    await expect(writer.submitDeployment(submit)).rejects.toMatchObject({ code: 'CREATE_ALREADY_ATTEMPTED' });
    expect(await writer.close({ timeoutMilliseconds: 50 })).toEqual(closed);
    expect(fetch).toHaveBeenCalledTimes(2);
    const reader = session(vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(project)).mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(json(deployment))).pages;
    await expect(reader.observeDeployment(identity, id)).resolves.toEqual({ state: 'pending', id });
    await expect(reader.observeDeployment(identity, id)).resolves.toEqual({ state: 'succeeded', id, origin });
    expect(await reader.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('rejects incomplete, ambiguous, and target-mismatched observations', async () => {
    const cases = [
      [list([deployment], 26), 'INVENTORY_INCOMPLETE'],
      [list([deployment, { ...deployment, id: '22345678-1234-1234-1234-123456789abc' }]), 'DEPLOYMENT_AMBIGUOUS'],
      [list([{ ...deployment, url: 'https://outside.example' }]), 'DEPLOYMENT_MISMATCH'],
      [list([{ ...deployment, project_name: 'foreign-project' }]), 'DEPLOYMENT_MISMATCH'],
    ] as const;
    for (const [response, code] of cases) {
      const { pages } = session(vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(project)).mockResolvedValueOnce(response));
      await expect(pages.observeDeployment(identity)).rejects.toMatchObject({ code });
      expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
    }
  });

  it('rejects a create acknowledgement with an explicit conflicting identity', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(project))
      .mockResolvedValueOnce(json({ id, project_name: 'other-project' }));
    const { pages } = session(fetch);
    await expect(pages.submitDeployment({ identity, manifest: '{}', headers: new Uint8Array() }))
      .rejects.toMatchObject({ code: 'DEPLOYMENT_MISMATCH' });
    await expect(pages.submitDeployment({ identity, manifest: '{}', headers: new Uint8Array() }))
      .rejects.toMatchObject({ code: 'CREATE_ALREADY_ATTEMPTED' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('refuses a redirect and cancels an actual over-limit body', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(4097)); }, cancel });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://outside.example' } }))
      .mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'application/json' } }));
    const { pages } = session(fetch);
    await expect(pages.project()).rejects.toMatchObject({ code: 'REDIRECT_REFUSED' });
    await expect(pages.project()).rejects.toMatchObject({ code: 'RESPONSE_LIMIT' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('cancels a pending reader and does not report closure before its cancellation settles', async () => {
    let start!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    let release!: () => void;
    const cancelled = new Promise<void>(resolve => { release = resolve; });
    const cancel = vi.fn(() => cancelled);
    const stream = new ReadableStream<Uint8Array>({ pull() { start(); }, cancel }, { highWaterMark: 0 });
    const { pages } = session(async () => new Response(stream, { headers: { 'content-type': 'application/json' } }));
    const reading = pages.project();
    const failed = reading.catch((error: unknown) => error);
    await started;
    expect(await pages.close({ timeoutMilliseconds: 20 })).toEqual({ status: 'unconfirmed', activeRequests: 1 });
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
    release();
    expect(await failed).toMatchObject({ code: 'REQUEST_UNCONFIRMED' });
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual(closed);
  });

  it('reports unconfirmed for a missing owner receipt or a pre-locked body', async () => {
    const owner = { fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(json(project)), close: async () => closed };
    Object.defineProperty(owner, 'close', { value: async () => undefined });
    const pages = createPagesSession({ ...options, createTransport: () => owner });
    await expect(pages.project()).resolves.toMatchObject({ name: projectName });
    expect(await pages.close({ timeoutMilliseconds: 50 })).toEqual({ status: 'unconfirmed', activeRequests: null });
    const body = new ReadableStream<Uint8Array>();
    const response = new Response(body, { headers: { 'content-type': 'application/json' } });
    const borrowedReader = body.getReader();
    try {
      const locked = session(async () => response).pages;
      await expect(locked.project()).rejects.toMatchObject({ code: 'REQUEST_UNCONFIRMED' });
      expect(await locked.close({ timeoutMilliseconds: 50 })).toEqual({ status: 'unconfirmed', activeRequests: null });
      expect(body.locked).toBe(true);
    } finally {
      await borrowedReader.cancel();
      borrowedReader.releaseLock();
    }
  });
});
