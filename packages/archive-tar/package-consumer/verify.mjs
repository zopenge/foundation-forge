import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { TextDecoder } from 'node:util';
import { gzipSync } from 'node:zlib';
import { inspectTarArchive } from '@openge/forge-archive-tar';

const empty = new Uint8Array(1024);
assert.deepEqual((await inspectTarArchive(gzipSync(empty), { format: 'tgz' })).entries, []);
await assert.rejects(inspectTarArchive(empty.subarray(0, 512), { format: 'tar' }), { code: 'INVALID_TAR' });

// 本地验包使用本次真正打出的归档，注册表消费没有本地文件引用。
const root = process.env.PACKAGE_CONSUMER_ROOT;
const name = '@openge/forge-archive-tar';
const spec = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')).dependencies[name];
if (spec.startsWith('file:')) {
  const input = await readFile(resolve(root, spec.slice(5)));
  const path = 'package/package.json';
  const { entries } = await inspectTarArchive(input, { format: 'tgz', readFiles: [path] });
  const manifest = entries.find(entry => entry.path === path);
  assert.equal(JSON.parse(new TextDecoder().decode(manifest.bytes)).name, name);
  assert.ok(entries.some(entry => entry.path === 'package/dist/index.js' && entry.sha256.length === 64));
  await assert.rejects(inspectTarArchive(input, { format: 'tgz', limits: { maxEntries: 1 } }),
    { code: 'LIMIT_EXCEEDED' });
}

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, shell: false,
});
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
