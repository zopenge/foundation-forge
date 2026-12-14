import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { inspectNpmVersion, readNpmPackageMetadata } from '../src/index.js';

const registry = 'https://registry.example/npm';
const name = '@example/tool';
const version = '1.0.0-rc.0';
const integrity = 'sha512-' + createHash('sha512').update('fixture').digest('base64');
const other = 'sha512-' + createHash('sha512').update('different').digest('base64');
const dist = { integrity, tarball: registry + '/@example/tool/-/tool-1.0.0-rc.0.tgz' };
const entry = { name, version, dist };
const metadata = { name, versions: { [version]: entry }, 'dist-tags': { next: version, latest: '0.9.0' } };
const read = (value: unknown) => readNpmPackageMetadata({ registry, name, fetch: async () => Response.json(value) });

describe('readNpmPackageMetadata', () => {
  it.each([
    ['full', '/%40example%2Ftool', 'application/json'],
    ['abbreviated', '/@example%2Ftool', 'application/vnd.npm.install-v1+json'],
  ] as const)('reads the requested %s document exactly once without credentials or redirects', async (format, path, accept) => {
    const fetch = vi.fn(async () => Response.json(metadata));
    const signal = new AbortController().signal;
    const result = await readNpmPackageMetadata({ fetch, registry: registry + '/', name, format, signal });
    expect(result).toMatchObject({ status: 'found', name, metadata });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(registry + path, expect.objectContaining({
      method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal, headers: { accept },
    }));
  });

  it('reports only a direct metadata 404 as absent, cancelling the unused response', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetch = vi.fn(async () => new Response(body, { status: 404 }));
    const result = await readNpmPackageMetadata({ registry, name: 'tool', fetch });
    expect(result).toMatchObject({ status: 'absent', name: 'tool' });
    expect(inspectNpmVersion({ result, version })).toMatchObject({ status: 'absent' });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(registry + '/tool', expect.anything());
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it.each([204, 206, 301, 401, 403, 429, 500])('never treats HTTP %i as absence or visibility', async status => {
    const result = await readNpmPackageMetadata({ registry, name, fetch: async () => new Response(null, { status }) });
    expect(result).toMatchObject({ status: 'unknown', httpStatus: status });
    expect(inspectNpmVersion({ result, version })).toEqual(result);
  });

  it('fails closed if the response was redirected, including a 404 after a redirect', async () => {
    const response = new Response('redirect', { status: 404 });
    Object.defineProperty(response, 'redirected', { value: true });
    expect(await readNpmPackageMetadata({ registry, name, fetch: async () => response }))
      .toMatchObject({ status: 'unknown', code: 'REDIRECT' });
    expect(response.body?.locked).toBe(false);
  });

  it('reports failed cleanup of a 404 instead of certifying absence', async () => {
    const body = new ReadableStream<Uint8Array>({ cancel() { throw new Error('cleanup'); } });
    const fetch = async () => new Response(body, { status: 404 });
    expect(await readNpmPackageMetadata({ registry, name, fetch }))
      .toMatchObject({ status: 'unknown', code: 'CLEANUP_FAILED', httpStatus: 404, cleanup: 'unverified' });
    expect(body.locked).toBe(false);
  });

  it('distinguishes a cancelled request from a transport failure', async () => {
    const controller = new AbortController();
    const fetch = async () => { controller.abort(); throw new Error('closed'); };
    expect(await readNpmPackageMetadata({ registry, name, signal: controller.signal, fetch }))
      .toMatchObject({ status: 'unknown', code: 'ABORTED' });
  });

  it('keeps transport errors structured and does not retry', async () => {
    const fetch = vi.fn(async () => { throw new Error('private details'); });
    const result = await readNpmPackageMetadata({ registry, name, fetch });
    expect(result).toMatchObject({ status: 'unknown', code: 'REQUEST_FAILED' });
    expect(JSON.stringify(result)).not.toContain('private details');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('enforces the decoded byte budget and rejects malformed UTF-8 and JSON', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(metadata));
    const fetch = async () => new Response(bytes);
    expect(await readNpmPackageMetadata({ registry, name, fetch, maxBytes: bytes.length }))
      .toMatchObject({ status: 'found' });
    expect(await readNpmPackageMetadata({ registry, name, fetch, maxBytes: bytes.length - 1 }))
      .toMatchObject({ status: 'unknown', code: 'LIMIT_EXCEEDED' });
    const damaged = new TextEncoder().encode(JSON.stringify({ ...metadata, extra: '?' }));
    damaged[damaged.indexOf(63)] = 255;
    for (const body of [damaged, '{']) {
      expect(await readNpmPackageMetadata({ registry, name, fetch: async () => new Response(body) }))
        .toMatchObject({ status: 'unknown', code: 'INVALID_METADATA' });
    }
  });

  it('rejects malformed package documents and wrong package identity', async () => {
    for (const value of [null, [], {}, { name }, { name, versions: [] }, { name, versions: null },
      { ...metadata, 'dist-tags': [] }, { ...metadata, 'dist-tags': { next: 1 } }, { ...metadata, name: 'other' },
      { ...metadata, 'dist-tags': { next: 'not-a-version' } }, { ...metadata, 'dist-tags': { '': version } }]) {
      expect(await read(value)).toMatchObject({ status: 'unknown', code: 'INVALID_METADATA' });
    }
  });

  it('rejects invalid names, registry bases and limits before I/O', async () => {
    const fetch = vi.fn(async () => Response.json(metadata));
    for (const input of [
      ...['', '.', '..', 'scope/name', '@scope/../name', 'a%2fb', 'a?q', 'a#fragment', '@scope/', 'a\\b'].map(name => ({ name })),
      ...['http://registry.example', 'file:///tmp', 'https://user@registry.example', registry + '?token=x',
        registry + '#fragment', registry + '/../other', registry + '/%2e%2e', registry + '/%2f', 'not a URL']
        .map(registry => ({ registry })),
      { maxBytes: -1 }, { maxBytes: 1.5 },
    ]) {
      expect(await readNpmPackageMetadata({ registry, name, fetch, ...input }))
        .toMatchObject({ status: 'unknown', code: 'INVALID_INPUT' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cancels a late response and avoids opening a pre-aborted request', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const fetch = vi.fn(async () => {
      controller.abort();
      return new Response(new ReadableStream<Uint8Array>({ cancel }));
    });
    for (const signal of [AbortSignal.abort(), controller.signal]) {
      expect(await readNpmPackageMetadata({ registry, name, fetch, signal }))
        .toMatchObject({ status: 'unknown', code: 'ABORTED' });
    }
    expect(fetch).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('inspectNpmVersion', () => {
  it('distinguishes a missing version from a tag pointing at an invisible version', async () => {
    const missing = await read({ name, versions: {} });
    expect(inspectNpmVersion({ result: missing, version, tag: 'next' }))
      .toMatchObject({ status: 'version_missing', matchingTags: [] });
    const result = await read({ ...metadata, versions: {}, 'dist-tags': { next: version, canary: version } });
    expect(inspectNpmVersion({ result, version, tag: 'next' }))
      .toMatchObject({ status: 'tag_first', matchingTags: ['canary', 'next'], tagVersion: version });
    expect(inspectNpmVersion({ result, version })).toMatchObject({ status: 'tag_first' });
  });

  it('reports visible metadata, expected integrity and tag evidence independently from byte verification', async () => {
    const result = await read(metadata);
    expect(inspectNpmVersion({ result, version }))
      .toMatchObject({ status: 'present', matchingTags: ['next'], versionMetadata: entry });
    expect(inspectNpmVersion({ result, version, tag: 'latest', expectedIntegrity: integrity }))
      .toMatchObject({ status: 'integrity_match', tagVersion: '0.9.0', versionMetadata: entry });
    expect(inspectNpmVersion({ result, version, expectedIntegrity: other }))
      .toMatchObject({ status: 'conflict', code: 'INTEGRITY_MISMATCH' });
    expect(inspectNpmVersion({ result, version, tag: 'constructor' })).not.toHaveProperty('tagVersion');
  });

  it('rejects ambiguous options, mismatched identities and malformed version documents', async () => {
    const result = await read(metadata);
    for (const input of [{ version: 'next' }, { version: '../1.0.0' }, { tag: '' }, { expectedIntegrity: 'sha1-abc' }]) {
      expect(inspectNpmVersion({ result, version, ...input })).toMatchObject({ status: 'unknown', code: 'INVALID_INPUT' });
    }
    for (const value of [null, [], {}, { ...entry, name: 'other' }, { ...entry, version: '2.0.0' },
      { ...entry, dist: {} }, { ...entry, dist: { integrity } }, { ...entry, dist: { ...dist, integrity: 'sha512-abc' } }]) {
      const invalid = await read({ ...metadata, versions: { [version]: value } });
      expect(inspectNpmVersion({ result: invalid, version })).toMatchObject({ status: 'unknown', code: 'INVALID_METADATA' });
    }
  });
});
