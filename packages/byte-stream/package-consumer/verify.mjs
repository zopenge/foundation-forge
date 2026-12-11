import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { collectBytes, consumeBytes, fromAsyncIterable, fromReadableStream } from '@openge/forge-byte-stream';

const input = Uint8Array.of(1, 2, 3);
const web = new globalThis.ReadableStream({
  start(controller) {
    controller.enqueue(input);
    controller.close();
  },
});
const bytes = await collectBytes(fromReadableStream(web), { maxBytes: 3, expectedBytes: 3 });
input.fill(0);
assert.deepEqual(bytes, Uint8Array.of(1, 2, 3));

const chunks = [];
const iterable = (async function* () { yield bytes; })();
assert.equal(await consumeBytes(fromAsyncIterable(iterable), { maxBytes: 3 }, chunk => { chunks.push(chunk); }), 3);
assert.deepEqual(chunks, [Uint8Array.of(1, 2, 3)]);

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, shell: false,
});
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
