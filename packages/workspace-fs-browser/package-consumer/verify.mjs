import assert from 'node:assert/strict';
import { createBrowserWorkspace } from '@openge/forge-workspace-fs-browser';
import { createMemoryWorkspace } from '@openge/forge-workspace-fs-browser/memory';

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
