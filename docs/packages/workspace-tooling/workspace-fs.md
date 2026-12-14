# 异步工作区文件系统

`@openge/forge-workspace-fs` 定义文件操作、虚拟路径、运行时能力和生命周期。`@openge/forge-workspace-fs-node` 提供磁盘目录，`@openge/forge-workspace-fs-browser` 提供浏览器持久工作区。调用方显式选择工厂。三个包的 `/memory` 入口均指向同一个内存实现。

## 文件操作

工作区初始化完成后，通过 `workspace.promises` 调用六种异步操作。

| 操作 | 参数和结果 |
| --- | --- |
| `readFile` | 默认返回独立的 `Uint8Array`，指定 `utf8` 或 `utf-8` 后返回字符串 |
| `writeFile` | 将 UTF-8 字符串或字节写入已有父目录，在首次等待前对输入做快照 |
| `mkdir` | 创建目录，`recursive: true` 可创建缺少的祖先目录 |
| `rm` | 删除文件或空目录。使用 `recursive` 可删除非空目录，使用 `force` 可接受目标缺失 |
| `stat` | 返回 `kind`、`isFile()` 和 `isDirectory()` |
| `readdir` | 返回按 UTF-16 码元排序的直接子项名称，`withFileTypes: true` 时同时返回类型 |

相对路径和以一个斜杠开头的虚拟绝对路径都从工作区根解析。`/` 表示根，允许列目录与读取类型，禁止删除。空路径、重复和尾随分隔符、反斜杠、点段、盘符、设备名及不具备跨平台文件语义的名称会得到 `INVALID_PATH`。权限与命名空间的保护范围请参阅对应运行时的包说明。

## 生命周期与容量

`init()` 合并并发打开请求。`dispose()` 立即停止接受新操作，等待在途操作排空后关闭 Provider。初始化过程中请求关闭，初始化调用得到 `WORKSPACE_DISPOSING`，关闭调用负责回收随后打开的资源。成功关闭后状态为 `idle`，可重新初始化。先前取得的文件操作对象始终属于原一代工作区。

关闭失败时状态为 `cleanup-failed`，新的文件操作会得到 `WORKSPACE_CLEANUP_FAILED`。再次调用 `dispose()` 会重试释放原资源。`WorkspaceError.code` 可用于区分缺失文件 `NOT_FOUND`、路径冲突、配额不足、并发锁缺失及存储句柄失效等情况。

`capabilities` 给出持久化类型、同步接口支持情况、可知的单文件上限与工作区配额。上限为 `null` 表示实现无法给出固定值。内存工厂接收可选 `maxFileBytes`、`maxBytes` 和 `label`。前者约束单个文件，`maxBytes` 只统计当前保存的文件内容，覆盖与删除按实际释放的字节计算。内存工作区关闭后释放内容。

## 使用内存工作区

根入口导出 `WorkspaceBase`、`WorkspaceError`、`normalizeWorkspacePath` 和公共类型。内存工厂在显式子入口，Node 和浏览器均可使用。

```sh
pnpm add @openge/forge-workspace-fs
```

```ts
import { createMemoryWorkspace } from '@openge/forge-workspace-fs/memory';

const workspace = createMemoryWorkspace({ maxFileBytes: 1024, maxBytes: 4096 });
await workspace.init();
try {
  await workspace.promises.writeFile('/example.txt', '工作区');
  const text = await workspace.promises.readFile('/example.txt', 'utf8');
  console.log(text);
} finally {
  await workspace.dispose();
}
```

需要持久化时选择 [Node 磁盘目录](workspace-fs-node.md)或[浏览器存储](workspace-fs-browser.md)。不会因其中一种初始化失败而切换到内存。
