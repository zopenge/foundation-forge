import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { createSingleFlight } from '@openge/forge-single-flight';

const started = Promise.withResolvers();
const finish = Promise.withResolvers();
let calls = 0;
const flights = createSingleFlight((key, signal) => {
  calls++;
  started.resolve({ key, signal });
  return finish.promise;
});
const prefetch = flights.acquire('sample');
const request = flights.acquire('sample');
const { key, signal } = await started.promise;
assert.equal(key, 'sample');
assert.equal(calls, 1);

const controller = new globalThis.AbortController();
const wait = request.wait(controller.signal);
const reason = new Error('cancelled');
controller.abort(reason);
await assert.rejects(wait, cause => cause === reason);
assert.equal(request.release(), false);
assert.equal(signal.aborted, false);
const result = { key };
finish.resolve(result);
assert.equal(await prefetch.wait(), result);
assert.equal(prefetch.release(), false);

const failure = new Error('cleanup failed');
const ready = Promise.withResolvers();
const closing = createSingleFlight((_key, signal) => new Promise((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(failure), { once: true });
  ready.resolve();
})).acquire('another');
await ready.promise;
assert.equal(closing.release(), true);
await closing.settled;
await assert.rejects(closing.wait(), cause => cause === failure);

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, shell: false,
});
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
