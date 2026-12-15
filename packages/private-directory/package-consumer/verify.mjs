import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { createLinuxPrivateDirectory, createWindowsNtfsPrivateDirectory } from '@openge/forge-private-directory';

const guard = await (process.platform === 'win32' ? createWindowsNtfsPrivateDirectory() : createLinuxPrivateDirectory());
const rootDirectory = await realpath(await mkdtemp(join(process.cwd(), 'pd-')));
try {
  const options = { rootDirectory, name: 'owner', files: ['record'] };
  await assert.rejects(guard.verify(options), { code: 'NOT_FOUND' });
  const snapshot = await guard.ensure(options);
  assert.equal(snapshot.created, true);
  assert.equal(snapshot.path, join(rootDirectory, 'owner'));
  await writeFile(join(snapshot.path, 'record'), 'content', { mode: 0o600 });
  await snapshot.verify();
  const observed = await guard.verify(options);
  assert.equal(observed.created, false);
  await assert.rejects(observed.verify(globalThis.AbortSignal.abort()), { code: 'OPERATION_ABORTED' });
  await assert.rejects(guard.ensure({ rootDirectory, name: 'a/b' }), { code: 'INVALID_OPTIONS' });
} finally {
  await rm(rootDirectory, { recursive: true, force: true });
}

assert.ok(process.env.PACKAGE_CONSUMER_TYPESCRIPT, 'CONSUMER_TYPESCRIPT_REQUIRED');
execFileSync(process.execPath, [process.env.PACKAGE_CONSUMER_TYPESCRIPT, '-p', 'tsconfig.json', '--pretty', 'false'],
  { cwd: import.meta.dirname, windowsHide: true, stdio: 'inherit' });
const browser = spawnSync(process.execPath, ['--conditions=browser', '--input-type=module', '--eval', `
  import assert from 'node:assert/strict';
  await assert.rejects(import('@openge/forge-private-directory'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
`], { encoding: 'utf8', windowsHide: true });
assert.equal(browser.status, 0, browser.stdout + browser.stderr);
