import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { captureFileSnapshot, FileSnapshotError } from '@openge/forge-file-snapshot';

const rootDirectory = await mkdtemp(join(process.cwd(), 'fsn-'));
try {
  const file = join(rootDirectory, 'sample.bin');
  const bytes = Uint8Array.of(0, 255, 13, 10);
  await writeFile(file, bytes);
  const input = { rootDirectory, path: 'sample.bin', maxBytes: bytes.length, hardLinks: 'reject' };
  const snapshot = await captureFileSnapshot(input);
  assert.deepEqual(snapshot.bytes, bytes);
  assert.equal(snapshot.canonicalPath, await realpath(file));
  await snapshot.verify();
  await writeFile(file, 'longer');
  await assert.rejects(snapshot.verify(), error => error instanceof FileSnapshotError && error.code === 'INTEGRITY_MISMATCH');
  await assert.rejects(captureFileSnapshot(input), { code: 'BUDGET_EXCEEDED' });
  assert.deepEqual(snapshot.bytes, bytes);
} finally {
  await rm(rootDirectory, { recursive: true, force: true });
}

const browser = spawnSync(process.execPath, ['--conditions=browser', '--input-type=module', '--eval', `
  import assert from 'node:assert/strict';
  await assert.rejects(import('@openge/forge-file-snapshot'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
`], { encoding: 'utf8', windowsHide: true });
assert.equal(browser.status, 0, browser.stdout + browser.stderr);
