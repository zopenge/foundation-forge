# `@openge/forge-workspace-fs-browser`

根入口的 `createBrowserWorkspace` 在支持 IndexedDB、Web Locks 和 Web Crypto 的安全浏览器环境内持久化文件。通用接口与释放语义见[工作区文件系统](workspace-fs.md)。

```sh
pnpm add @openge/forge-workspace-fs-browser
```

```ts
import { createBrowserWorkspace } from '@openge/forge-workspace-fs-browser';

const workspace = createBrowserWorkspace({ name: 'documents', maxListEntries: 1024 });
await workspace.init();
try {
  console.log(await workspace.promises.readdir('/'));
} finally {
  await workspace.dispose();
}
```

## 持久化与限制

同源、同一存储分区且 `name` 相同的实例共享数据。文件内容和元数据在同一 IndexedDB 事务中提交，读取时核对长度及 SHA-256。关闭释放连接，浏览器驱逐或清除站点数据可能移除工作区。

单次列目录默认最多 4096 个直接子项、合计 1 MiB UTF-8 子名称。`maxListEntries`、`maxListNameBytes` 接受非负安全整数，通过 `capabilities` 可读取。超限返回 `METADATA_LIMIT`，仍可按路径读取文件。运行时决定存储配额，`quotaBytes` 与 `maxFileBytes` 为 `null`。

存储或锁不可用时检查 `STORAGE_UNAVAILABLE` 和 `LOCK_UNAVAILABLE`。配额不足、数据损坏、数据库版本变化后的旧连接分别对应 `QUOTA_EXCEEDED`、`CORRUPT_DATA`、`WORKSPACE_STALE`。只需内存时直接使用 `@openge/forge-workspace-fs-browser/memory`。
