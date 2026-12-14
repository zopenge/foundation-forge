# `@openge/forge-workspace-fs-node`

根入口仅用于 Node.js，`createNodeWorkspace` 将已有的绝对目录映射到虚拟根。通用文件操作、路径规则与生命周期见[工作区文件系统](workspace-fs.md)。

```sh
pnpm add @openge/forge-workspace-fs-node
```

```ts
import { createNodeWorkspace } from '@openge/forge-workspace-fs-node';

export async function listRoot(rootDirectory: string) {
  const workspace = createNodeWorkspace({ rootDirectory });
  await workspace.init();
  try {
    return await workspace.promises.readdir('/');
  } finally {
    await workspace.dispose();
  }
}
```

相对目录会触发 `INVALID_OPTIONS`。初始化核对根和祖先，操作检查可见符号链接、junction 和特殊文件。递归删除先检查子树，删除前再次核对身份，发现不安全替换时可返回 `UNSAFE_PATH`。调用方须控制目录及祖先的并发修改。路径检查与实际系统调用之间仍有竞争窗口，递归删除遇到错误可能已完成部分操作。

同目录写入通过私有名称替换目标。读硬链接会看到共享内容，替换某个名字不会改写其他名字指向的旧内容。进程中断可能留下未完成的私有文件。磁盘可用空间和权限由操作系统决定，关闭后文件保留。

`@openge/forge-workspace-fs-node/memory` 重导出内存工厂，该子入口也允许浏览器导入。
