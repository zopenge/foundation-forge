import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { createBrowserWorkspace } from '@openge/forge-workspace-fs-browser';
import { createMemoryWorkspace } from '@openge/forge-workspace-fs-browser/memory';
import { createOpfsWorkspace } from '@openge/forge-workspace-fs-browser/opfs';

assert.ok(process.env.PACKAGE_CONSUMER_TYPESCRIPT, 'CONSUMER_TYPESCRIPT_REQUIRED');
execFileSync(process.execPath, [process.env.PACKAGE_CONSUMER_TYPESCRIPT, '-p',
  fileURLToPath(new URL('./tsconfig.json', import.meta.url)), '--pretty', 'false'], { windowsHide: true, stdio: 'inherit' });

const opfs = createOpfsWorkspace({ name: 'consumer-private' });
assert.equal(opfs.capabilities.label, 'opfs');
await assert.rejects(opfs.createWriter('/file'), { code: 'WORKSPACE_NOT_READY' });
await assert.rejects(opfs.init(), { code: 'STORAGE_UNAVAILABLE' });
await opfs.dispose();

const persistent = createBrowserWorkspace({ name: 'consumer-private' });
assert.equal(persistent.capabilities.persistence, 'persistent');
await assert.rejects(persistent.promises.stat('/'), { code: 'WORKSPACE_NOT_READY' });
assert.throws(() => createBrowserWorkspace({ name: '' }), { code: 'INVALID_OPTIONS' });

const memory = createMemoryWorkspace();
await memory.init();
try {
  await memory.promises.writeFile('/packed', 'public entry');
  assert.equal(await memory.promises.readFile('/packed', 'utf8'), 'public entry');
} finally { await memory.dispose(); }
