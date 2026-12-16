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

## IndexedDB 持久化与限制

同源、同一存储分区且 `name` 相同的实例共享数据。文件内容和元数据在同一 IndexedDB 事务中提交，读取时核对长度及 SHA-256。关闭释放连接，浏览器驱逐或清除站点数据可能移除工作区。

单次列目录默认最多 4096 个直接子项、合计 1 MiB UTF-8 子名称。`maxListEntries`、`maxListNameBytes` 接受非负安全整数，通过 `capabilities` 可读取。超限返回 `METADATA_LIMIT`，仍可按路径读取文件。运行时决定存储配额，`quotaBytes` 与 `maxFileBytes` 为 `null`。

存储或锁不可用时检查 `STORAGE_UNAVAILABLE` 和 `LOCK_UNAVAILABLE`。配额不足、数据损坏、数据库版本变化后的旧连接分别对应 `QUOTA_EXCEEDED`、`CORRUPT_DATA`、`WORKSPACE_STALE`。只需内存时直接使用 `@openge/forge-workspace-fs-browser/memory`。

## OPFS 工作区

在安全上下文中通过 `@openge/forge-workspace-fs-browser/opfs` 显式选择源私有文件系统。窗口和专用 Worker 都需要 `navigator.storage.getDirectory()`、可写文件句柄、IndexedDB、Web Locks 及 Web Crypto。不可用或权限被拒时报告错误，不切换存储。与根入口同名的工作区彼此隔离。站点数据清理及浏览器驱逐会影响已提交内容和检查点。

```ts
import { createOpfsWorkspace } from '@openge/forge-workspace-fs-browser/opfs';

const workspace = createOpfsWorkspace({ name: 'documents' });
await workspace.init();
try {
  const writer = await workspace.createWriter('/notes', { resume: true });
  try {
    const source = Uint8Array.of(1, 2, 3, 4, 5);
    await writer.write(source.subarray(writer.byteLength));
    await writer.checkpoint();
    await writer.commit({
      byteLength: 5,
      sha256: '74f81fe167d99b4cb41d6d0ccda82278caee9f3e2f25d5e5a3936ff3dcec60d0',
    });
  } finally { await writer.abort({ keepPartial: true }); }
  const middle = await workspace.readRange('/notes', 1, 3);
  for await (const bytes of workspace.openRead('/notes')) console.log(bytes.length);
} finally { await workspace.dispose(); }
```

### 写入与恢复

1. 先用 `promises.mkdir` 创建需要的父目录。写入器独占文件并共享祖先路径的 Web Lock。不同文件可并行写，同一路径写冲突和删除含活跃写入器的目录会返回 `LOCK_UNAVAILABLE`。
2. 同一写入器按顺序等待每次调用。单次 `write(bytes, signal?)` 在交还控制权前复制最多 8 MiB。每个文件最多 65,536 块，每块最多 1 MiB。频繁检查点会提前耗尽块数，理论上限为 64 GiB。浏览器配额和可分配内存可能更小。
3. `checkpoint(signal?)` 封存当前缓冲并返回持久化的 `byteLength`。读者只能看到已提交版本。`commit(expected?, signal?)` 回读各块，计算完整文件摘要，核对可选的长度及小写十六进制 SHA-256，再通过单次 IndexedDB 事务切换目录和版本指针，返回完整性信息。调用方负责提供可信的预期值。
4. 创建写入器可传入 `signal`。提交前取消报告 `AbortError`，已提交的事务不会因迟到的取消回退。在 `finally` 中等待 `abort()` 释放锁并丢弃草稿，已提交的文件保持原样。`abort({ keepPartial: true })` 和 `dispose()` 保留最近检查点。
5. 恢复相同来源时指定 `resume: true`，系统剔除异常中断后未确认的尾部并逐块复核。调用方从 `writer.byteLength` 继续写。重新从头写时省略 `resume`。删除当前版本及隐藏草稿用 `promises.rm(path, { force: true })`。

### 读取与失败

`fileInfo(path, signal?)` 只查已提交的长度和摘要。`readRange(path, offset, length, signal?)` 按零起点字节偏移读取指定长度，越界拒绝。`openRead(path, { offset, length, chunkBytes, signal })` 所有选项可省，默认每次最多返回 64 KiB，可设置 1 字节到 1 MiB。每次读取先验证命中的存储块，完整读取在结束时再核对文件摘要。并发替换可能导致读取中止，重新打开才能取得新版本。

权限和配额错误沿用上述分类。完整性错误为 `CORRUPT_DATA`。发布后回收旧块失败可能出现 `WORKSPACE_CLEANUP_FAILED`，重试前应查看 `fileInfo`。待回收标记与版本指针一并保存，重新打开工作区会继续处理。

### 验证

单元测试覆盖通用接口、权限、写入限额、校验、取消及故障注入。读取真实发布包时，将 [浏览器消费用例](../../../packages/workspace-fs-browser/package-consumer/browser-contract.mjs) 与隔离安装的依赖一同打包。在受控的安全来源内，分别从窗口和专用 Worker 调用 `verifyOpfsConsumer`，每次使用不同的空工作区名。验证跨进程恢复时，在检查点之后停止 Worker，重新打开同一来源和配置，核对恢复长度和最终字节。
