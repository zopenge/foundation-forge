import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import process from 'node:process';
import { inspectNpmVersion, readNpmPackageMetadata, verifyNpmTarball } from '@openge/forge-npm-registry';

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const run = { cwd: import.meta.dirname, windowsHide: true, shell: false };
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], { ...run, encoding: 'utf8' });
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);

// 现场生成含 package/package.json 的真实 gzip 归档，字节全部留在内存。
const packed = spawnSync('tar', ['-czf', '-', 'package/package.json'], run);
assert.equal(packed.status, 0, packed.error?.message ?? packed.stderr.toString());
const bytes = packed.stdout;
const { name, version } = JSON.parse(await readFile(new globalThis.URL('./package/package.json', import.meta.url), 'utf8'));
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const requests = [];
let mode = 'valid';
let registry;
const path = '/npm/@example/tool/-/tool-1.0.0-rc.0.tgz';
const server = createServer((request, response) => {
  requests.push({ url: request.url, method: request.method, authorization: request.headers.authorization });
  if (request.url === '/npm/%40example%2Ftool' || request.url === '/npm/@example%2Ftool') {
    const dist = { integrity, tarball: registry + path.slice('/npm'.length) };
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ name, versions: { [version]: { name, version, dist } }, 'dist-tags': { next: version } }));
  } else if (request.url === path && mode === 'redirect') {
    response.writeHead(302, { location: '/other' }).end();
  } else if (request.url === path) {
    const body = new Uint8Array(bytes);
    if (mode === 'changed') body[0] ^= 1;
    response.write(body.subarray(0, 16));
    response.end(body.subarray(16));
  } else {
    response.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  registry = 'http://127.0.0.1:' + address.port + '/npm';
  const request = { registry, name, fetch: globalThis.fetch, signal: globalThis.AbortSignal.timeout(15_000) };
  const result = await readNpmPackageMetadata(request);
  const inspection = inspectNpmVersion({ result, version, tag: 'next', expectedIntegrity: integrity });
  assert.equal(inspection.status, 'integrity_match');
  assert.equal(inspection.tagVersion, version);
  const abbreviated = await readNpmPackageMetadata({ ...request, format: 'abbreviated' });
  assert.equal(inspectNpmVersion({ result: abbreviated, version }).status, 'present');
  const options = {
    ...request, version, versionMetadata: inspection.versionMetadata, expectedIntegrity: integrity,
    maxBytes: bytes.length, expectedBytes: bytes.length,
  };
  const verified = await verifyNpmTarball(options);
  assert.deepEqual(verified, { status: 'verified', name, version, integrity, byteLength: bytes.length });
  mode = 'changed';
  const conflict = await verifyNpmTarball(options);
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.source, 'tarball');
  mode = 'redirect';
  const redirected = await verifyNpmTarball(options);
  assert.equal(redirected.status, 'unknown');
  assert.equal(redirected.code, 'REDIRECT');
  assert.deepEqual(requests.map(row => row.url), ['/npm/%40example%2Ftool', '/npm/@example%2Ftool', path, path, path]);
  assert.ok(requests.every(row => row.method === 'GET' && row.authorization === undefined));
} finally {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
