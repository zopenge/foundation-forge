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

## 显式运行时

```ts
import { createNodeWorkspace } from '@openge/forge-workspace-fs-node';
const workspace = createNodeWorkspace({ rootDirectory });
await workspace.init();
try {
  await workspace.promises.mkdir('notes', { recursive: true });
  await workspace.promises.writeFile('/notes/example.txt', '工作区');
} finally {
  await workspace.dispose();
}
```

浏览器应用从 `@openge/forge-workspace-fs-browser` 导入 `createBrowserWorkspace({ name })`。持久化格式使用专有命名空间，目录与文件内容共享 IndexedDB 的原子事务。运行环境须支持 IndexedDB 和 Web Locks。调用方可以选用显式内存入口处理临时工作区。产品迁移应告知用户如何重新创建或导入内容，旧存储的清理属于独立操作。

浏览器单次列目录的默认上限为 4096 个直接子项、1 MiB 的 UTF-8 子名称。这两项通过工厂参数 `maxListEntries`、`maxListNameBytes` 配置，并可从 `capabilities` 查询。超出其中一项时，操作以 `METADATA_LIMIT` 拒绝整个结果。文件内容只在 `readFile` 时读取。
