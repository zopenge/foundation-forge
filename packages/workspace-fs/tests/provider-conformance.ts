import type { WorkspaceFs } from '../src/contracts.js';

/** 在测试私有的新工作区运行。此套件也可直接打包进真实浏览器测试页面。 */
export async function verifyWorkspaceFsConformance(workspace: WorkspaceFs): Promise<void> {
  function equal(actual: unknown, expected: unknown, label: string) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('CONFORMANCE_' + label);
  }
  async function rejects(operation: Promise<unknown>, code: string) {
    try { await operation; }
    catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === code) return;
      throw error;
    }
    throw new Error('CONFORMANCE_EXPECTED_' + code);
  }
  await Promise.all([workspace.init(), workspace.init()]);
  const io = workspace.promises;
  try {
    await rejects(io.mkdir('/'), 'ALREADY_EXISTS');
    await io.mkdir('/tree/nested', { recursive: true });
    await io.mkdir('tree/nested', { recursive: true });
    await io.writeFile('/tree/文本', '\ufeff工作区', 'utf8');
    const mutable = Uint8Array.of(0, 1, 2);
    const write = io.writeFile('/tree/a', mutable);
    mutable.fill(0); await write;
    const copy = await io.readFile('tree/a'); copy.fill(0);
    equal(Array.from(await io.readFile('/tree/a')), [0, 1, 2], 'OWNED_BYTES');
    equal(await io.readFile('tree/文本', 'utf-8'), '\ufeff工作区', 'UTF8');
    equal((await io.stat('/tree')).isDirectory(), true, 'DIRECTORY');
    equal((await io.stat('tree/a')).isFile(), true, 'FILE');
    equal(await io.readdir('/tree'), ['a', 'nested', '文本'], 'ORDER');
    equal((await io.readdir('tree', { withFileTypes: true })).map(e => [e.name, e.kind, e.isDirectory()]),
      [['a', 'file', false], ['nested', 'directory', true], ['文本', 'file', false]], 'DIRENTS');
    await rejects(io.readFile('tree'), 'IS_DIRECTORY');
    await rejects(io.stat('unknown'), 'NOT_FOUND');
    await rejects(io.readdir('tree/a'), 'NOT_DIRECTORY');
    await rejects(io.writeFile('tree/nested', 'x'), 'IS_DIRECTORY');
    await rejects(io.rm('tree'), 'DIRECTORY_NOT_EMPTY');
    await rejects(io.rm('/', { force: true, recursive: true }), 'INVALID_PATH');
    await rejects(io.writeFile('tree/../other', 'x'), 'INVALID_PATH');
    await io.rm('tree/nested');
    await io.rm('tree', { recursive: true });
    await io.rm('tree/missing', { recursive: true, force: true });
    equal(await io.readdir('/'), [], 'EMPTY');
  } finally { await workspace.dispose(); }
  await rejects(io.stat('/'), 'WORKSPACE_NOT_READY');
}
