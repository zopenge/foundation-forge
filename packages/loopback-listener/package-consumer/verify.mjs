import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import process from 'node:process';
import { listenLoopback } from '@openge/forge-loopback-listener';

const server = createServer();
const other = createServer();
try {
  const { port, host } = await listenLoopback(server, { retryOn: ['EADDRINUSE', 'EACCES'] });
  assert.equal(host, '127.0.0.1');
  assert.equal(server.address().port, port);
  await assert.rejects(listenLoopback(other, { port }), { code: 'BIND_FAILED', attempts: 1, systemCode: 'EADDRINUSE' });
} finally {
  await Promise.all([server, other].filter(item => item.listening).map(item =>
    new Promise((done, fail) => item.close(error => error ? fail(error) : done()))));
}

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, shell: false,
});
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
