import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { WorkspaceBase, WorkspaceError, normalizeWorkspacePath } from '@openge/forge-workspace-fs';
import { createMemoryWorkspace } from '@openge/forge-workspace-fs/memory';

assert.ok(process.env.PACKAGE_CONSUMER_TYPESCRIPT, 'CONSUMER_TYPESCRIPT_REQUIRED');
execFileSync(process.execPath, [process.env.PACKAGE_CONSUMER_TYPESCRIPT, '-p',
  fileURLToPath(new URL('./tsconfig.json', import.meta.url)), '--pretty', 'false'], { windowsHide: true, stdio: 'inherit' });

assert.equal(normalizeWorkspacePath('目录/文本'), '/目录/文本');
assert.throws(() => normalizeWorkspacePath('/x/COM².dat'), WorkspaceError);
const workspace = createMemoryWorkspace({ maxBytes: 12 });
assert.ok(workspace instanceof WorkspaceBase);
await workspace.init();
try {
  const io = workspace.promises;
  await io.mkdir('/tree/child', { recursive: true });
  await io.writeFile('/tree/内容', '实际');
  assert.equal(await io.readFile('/tree/内容', 'utf8'), '实际');
  assert.equal((await io.stat('/tree/内容')).kind, 'file');
  assert.deepEqual((await io.readdir('/tree', { withFileTypes: true })).map(e => [e.name, e.kind]),
    [['child', 'directory'], ['内容', 'file']]);
  await io.rm('/tree', { recursive: true });
  await assert.rejects(io.stat('/tree'), { code: 'NOT_FOUND' });
} finally {
  await workspace.dispose();
}
