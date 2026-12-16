import { createBrowserWorkspace } from '@openge/forge-workspace-fs-browser';
import { createOpfsWorkspace } from '@openge/forge-workspace-fs-browser/opfs';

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

/** 在真实安全上下文中从相同来源的另一个实例检查提交边界。 */
export async function verifyOpfsConsumer(name) {
  const first = createOpfsWorkspace({ name });
  const second = createOpfsWorkspace({ name });
  try {
    await Promise.all([first.init(), second.init()]);
    await first.promises.mkdir('/nested');
    await first.promises.writeFile('/nested/file', 'before');
    const pending = await first.createWriter('/nested/file');
    await pending.write(Uint8Array.of(1, 2, 3));
    await pending.checkpoint();
    if (await second.promises.readFile('/nested/file', 'utf8') !== 'before') throw new Error('PACKED_VISIBLE_DRAFT');
    const blocked = await second.createWriter('/nested/file').then(() => false, error => error.code === 'LOCK_UNAVAILABLE');
    if (!blocked) throw new Error('PACKED_LOST_LOCK');
    await pending.write(Uint8Array.of(200));
    await first.dispose();
    const next = await second.createWriter('/nested/file', { resume: true });
    if (next.byteLength !== 3) throw new Error('PACKED_WRONG_OFFSET');
    await next.write(Uint8Array.of(4, 5));
    const actual = await next.commit({
      byteLength: 5, sha256: '74f81fe167d99b4cb41d6d0ccda82278caee9f3e2f25d5e5a3936ff3dcec60d0',
    });
    const range = await second.readRange('/nested/file', 1, 3);
    if (range.toString() !== '2,3,4') throw new Error('PACKED_WRONG_RANGE');
    await first.init();
    if ((await first.fileInfo('/nested/file')).sha256 !== actual.sha256) throw new Error('PACKED_LOST_PUBLICATION');
    const ordered = [];
    for await (const bytes of first.openRead('/nested/file', { chunkBytes: 2 })) ordered.push(...bytes);
    if (ordered.toString() !== '1,2,3,4,5') throw new Error('PACKED_WRONG_STREAM');
    await first.promises.rm('/nested', { recursive: true });
  } finally { await Promise.all([first.dispose(), second.dispose()]); }
}
