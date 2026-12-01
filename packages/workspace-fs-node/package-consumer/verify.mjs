import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { createNodeWorkspace } from '@openge/forge-workspace-fs-node';

const root = await mkdtemp(join(process.cwd(), 'disk-'));
try {
  const writer = createNodeWorkspace({ rootDirectory: root });
  await writer.init();
  try {
    assert.equal(writer.capabilities.persistence, 'persistent');
    await writer.promises.mkdir('/nested');
    await writer.promises.writeFile('/nested/data', 'persistent bytes');
    assert.equal(await readFile(join(root, 'nested/data'), 'utf8'), 'persistent bytes');
  } finally { await writer.dispose(); }
  const reader = createNodeWorkspace({ rootDirectory: root });
  await reader.init();
  try {
    assert.equal(await reader.promises.readFile('/nested/data', 'utf8'), 'persistent bytes');
    const [entry] = await reader.promises.readdir('/nested', { withFileTypes: true });
    assert.equal(entry.name, 'data');
    assert.equal(entry.isFile(), true);
    await reader.promises.rm('/nested', { recursive: true });
    await assert.rejects(reader.promises.stat('/nested'), { code: 'NOT_FOUND' });
  } finally { await reader.dispose(); }
} finally { await rm(root, { recursive: true, force: true }); }

const browser = spawnSync(process.execPath, ['--conditions=browser', '--input-type=module', '--eval', `
  import assert from 'node:assert/strict';
  await assert.rejects(import('@openge/forge-workspace-fs-node'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const { createMemoryWorkspace } = await import('@openge/forge-workspace-fs-node/memory');
  const workspace = createMemoryWorkspace();
  await workspace.init();
  try {
    await workspace.promises.writeFile('/value', 'memory');
    assert.equal(await workspace.promises.readFile('/value', 'utf8'), 'memory');
  } finally { await workspace.dispose(); }
`], { cwd: process.cwd(), encoding: 'utf8', windowsHide: true });
assert.equal(browser.status, 0, browser.stdout + browser.stderr);
