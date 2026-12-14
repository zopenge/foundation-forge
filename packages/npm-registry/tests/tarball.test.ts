import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { inspectNpmVersion, readNpmPackageMetadata, verifyNpmTarball } from '../src/index.js';

const registry = 'https://registry.example/npm';
const name = '@example/tool';
const version = '1.2.3';
const path = '/@example/tool/-/tool-1.2.3.tgz';
const tarball = registry + path;
const bytes = Uint8Array.from({ length: 512 }, (_, i) => i);
const digest = (value: Uint8Array) => 'sha512-' + createHash('sha512').update(value).digest('base64');
const integrity = digest(bytes);
const dist = { integrity, tarball };
const versionMetadata = { name, version, dist };
const input = { registry, name, version, versionMetadata, expectedIntegrity: integrity, maxBytes: bytes.length };

describe('verifyNpmTarball', () => {
  it('hashes all chunks and waits for EOF at the budget', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 135));
        controller.enqueue(bytes.subarray(135));
        controller.close();
      },
    });
    const response = new Response(stream);
    const fetch = vi.fn(async () => response);
    const result = await verifyNpmTarball({ ...input, fetch, expectedBytes: bytes.length });
    expect(result).toMatchObject({ status: 'verified', name, version, integrity, byteLength: bytes.length });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(tarball, expect.objectContaining({
      method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store',
    }));
    expect(stream.locked).toBe(false);
  });

  it('checks the decoded length independently of a compressed wire length', async () => {
    const fetch = async () => new Response(bytes, { headers: { 'content-encoding': 'gzip', 'content-length': '19' } });
    expect(await verifyNpmTarball({ ...input, fetch })).toMatchObject({ status: 'verified', byteLength: bytes.length });
    for (const expectedBytes of [511, 513]) {
      expect(await verifyNpmTarball({ ...input, fetch, maxBytes: 1024, expectedBytes }))
        .toMatchObject({ status: 'conflict', code: 'LENGTH_MISMATCH', source: 'tarball' });
    }
  });

  it('distinguishes a conflicting published digest from a changed download of the same length', async () => {
    const changed = bytes.slice();
    changed[0] = 255;
    const fetch = vi.fn(async () => new Response(changed));
    expect(await verifyNpmTarball({ ...input, fetch, expectedIntegrity: digest(changed) }))
      .toMatchObject({ status: 'conflict', code: 'INTEGRITY_MISMATCH', source: 'metadata' });
    expect(fetch).not.toHaveBeenCalled();
    expect(await verifyNpmTarball({ ...input, fetch }))
      .toMatchObject({ status: 'conflict', code: 'INTEGRITY_MISMATCH', source: 'tarball', integrity: digest(changed) });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not accept an empty stream even with the corresponding digest', async () => {
    const empty = new Uint8Array();
    const expectedIntegrity = digest(empty);
    const entry = { ...versionMetadata, dist: { tarball, integrity: expectedIntegrity } };
    expect(await verifyNpmTarball({ ...input, versionMetadata: entry, expectedIntegrity, fetch: async () => new Response(empty) }))
      .toMatchObject({ status: 'conflict', code: 'LENGTH_MISMATCH' });
  });

  it('restricts the URL to the exact registry, base path, scope, package and version before sending a request', async () => {
    const fetch = vi.fn(async () => new Response(bytes));
    for (const url of [
      'https://other.example/npm' + path, 'https://user@registry.example/npm' + path, 'https://registry.example' + path,
      registry + '/@other/tool/-/tool-1.2.3.tgz', registry + '/@example/tool/-/tool-1.2.4.tgz',
      registry + '/@example/tool/-/other-1.2.3.tgz', registry + '/%2e%2e/npm' + path, registry + '/other/..' + path,
      tarball + '?token=test', tarball + '#url', path, 'data:application/octet-stream,test', '',
    ]) {
      const entry = { ...versionMetadata, dist: { integrity, tarball: url } };
      const result = await readNpmPackageMetadata({
        registry, name, fetch: async () => Response.json({ name, versions: { [version]: entry } }),
      });
      expect(inspectNpmVersion({ result, version, expectedIntegrity: integrity }))
        .toMatchObject({ status: 'unknown', code: 'INVALID_TARBALL_URL' });
      expect(await verifyNpmTarball({ ...input, versionMetadata: entry, fetch }))
        .toMatchObject({ status: 'unknown', code: 'INVALID_TARBALL_URL' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks the requested identity, canonical SRI and limits again before download', async () => {
    const fetch = vi.fn(async () => new Response(bytes));
    for (const change of [
      { name: 'elsewhere' }, { version: '1.2.4' }, { versionMetadata: { ...versionMetadata, name: 'elsewhere' } },
      { versionMetadata: { ...versionMetadata, dist: { ...dist, integrity: 'sha1-xyz' } } },
    ]) {
      expect(await verifyNpmTarball({ ...input, fetch, ...change }))
        .toMatchObject({ status: 'unknown', code: 'INVALID_METADATA' });
    }
    for (const change of [
      { registry: 'http://registry.example/npm' }, { name: '../tool' }, { version: '../v' },
      { expectedBytes: -3 }, { expectedBytes: 513 }, { maxBytes: 0 }, { maxBytes: Infinity }, { expectedIntegrity: '' },
      { expectedIntegrity: integrity + ' ' + integrity }, { expectedIntegrity: integrity.slice(0, -3) + 'B==' },
    ]) {
      expect(await verifyNpmTarball({ ...input, fetch, ...change })).toMatchObject({ status: 'unknown', code: 'INVALID_INPUT' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a 404 archive, missing body and foreign final URL without consuming their bytes', async () => {
    const foreign = new Response(bytes);
    Object.defineProperty(foreign, 'url', { value: 'https://other.example/npm' + path });
    for (const [response, code] of [
      [new Response('missing', { status: 404 }), 'HTTP_ERROR'],
      [new Response(null), 'MISSING_BODY'],
      [foreign, 'REDIRECT'],
    ] as const) {
      expect(await verifyNpmTarball({ ...input, fetch: async () => response })).toMatchObject({ status: 'unknown', code });
      expect(response.body?.locked).not.toBe(true);
    }
  });

  it('cancels an over-budget download and releases its reader when cancellation fails', async () => {
    const cancel = vi.fn(async () => { throw new Error('failed to cancel'); });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.enqueue(Uint8Array.of(1));
      },
      cancel,
    });
    expect(await verifyNpmTarball({ ...input, fetch: async () => new Response(body) }))
      .toMatchObject({ status: 'unknown', code: 'LIMIT_EXCEEDED', cleanup: 'unverified' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('preserves the precise length conflict even if cancellation fails', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes); },
      cancel() { throw new Error('cleanup'); },
    });
    expect(await verifyNpmTarball({ ...input, expectedBytes: 511, fetch: async () => new Response(body) }))
      .toMatchObject({ status: 'conflict', code: 'LENGTH_MISMATCH', cleanup: 'unverified' });
    expect(body.locked).toBe(false);
  });

  it('aborts a pending read and closes the stream once', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull() { controller.abort(); }, cancel }, { highWaterMark: 0 });
    expect(await verifyNpmTarball({ ...input, signal: controller.signal, fetch: async () => new Response(body) }))
      .toMatchObject({ status: 'unknown', code: 'ABORTED' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('never verifies bytes when the stream fails after a matching prefix', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes); },
      pull(controller) { controller.error(new Error('stream failed')); },
    });
    const response = new Response(body);
    expect(await verifyNpmTarball({ ...input, fetch: async () => response }))
      .toMatchObject({ status: 'unknown', code: 'READ_FAILED' });
    expect(response.bodyUsed).toBe(true);
    expect(body.locked).toBe(false);
  });
});
