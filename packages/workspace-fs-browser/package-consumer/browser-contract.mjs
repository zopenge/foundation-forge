import { createBrowserWorkspace } from '@openge/forge-workspace-fs-browser';

/** 在浏览器的独立测试命名空间中验证已安装包的公开入口。 */
export async function verifyBrowserWorkspaceConsumer(name) {
  const first = createBrowserWorkspace({ name });
  const second = createBrowserWorkspace({ name });
  await Promise.all([first.init(), second.init()]);
  try {
    await first.promises.mkdir('/nested');
    const bytes = Uint8Array.of(0, 1, 2, 255);
    const pending = first.promises.writeFile('/nested/file', bytes);
    bytes.fill(0);
    await pending;
    const read = await second.promises.readFile('/nested/file');
    if (read.toString() !== '0,1,2,255') throw new Error('PACKED_BROWSER_BYTES');
    const children = await second.promises.readdir('/nested', { withFileTypes: true });
    if (children.length !== 1 || children[0].name !== 'file' || !children[0].isFile()) throw new Error('PACKED_BROWSER_DIRECTORY');
  } finally { await Promise.all([first.dispose(), second.dispose()]); }
}
