import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { createPendingTasks } from '@openge/forge-pending-tasks';

const tasks = createPendingTasks();
const error = new Error('first failure');
const first = Promise.reject(error);
assert.equal(tasks.track(first), first);
const last = Promise.withResolvers();
const drained = tasks.drain().then(() => assert.equal(tasks.size, 0));
tasks.track(last.promise);
await assert.rejects(first, cause => cause === error);
assert.equal(tasks.size, 1);
last.resolve();
await drained;

const compiler = process.env.PACKAGE_CONSUMER_TYPESCRIPT;
assert.ok(compiler, 'CONSUMER_TYPESCRIPT_REQUIRED');
const types = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--pretty', 'false'], {
  cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, shell: false,
});
assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
