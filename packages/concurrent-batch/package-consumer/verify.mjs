import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { ConcurrentBatchError, forEachConcurrent } from '@openge/forge-concurrent-batch';

const seen = [];
await forEachConcurrent([1, 1, 2], { concurrency: 2 }, value => { seen.push(value); });
assert.deepEqual(seen, [1, 1, 2]);
await assert.rejects(forEachConcurrent([], { concurrency: 0 }, () => {}), ConcurrentBatchError);

const failure = new Error('stop');
const events = [];
await assert.rejects(forEachConcurrent([0, 1, 2], { concurrency: 2 }, async (item, signal) => {
  events.push(item);
  if (item === 0) throw failure;
  await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  events.push(signal.reason);
}), error => error === failure);
assert.deepEqual(events, [0, 1, failure]);

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, shell: false,
});
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
