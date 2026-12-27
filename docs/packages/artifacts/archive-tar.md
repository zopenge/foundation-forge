# @openge/forge-archive-tar

在 Node.js 22.14 及以上版本只读核验内存中的 TAR 或 TGZ。根入口为 ESM，依赖 [归档安全检查](archive-safety.md)和[制品完整性](artifact-integrity.md)。不创建文件或目录。

```sh
pnpm add @openge/forge-archive-tar
```

## 读取清单与指定文件

```ts
import { readFile } from 'node:fs/promises';
import { inspectTarArchive } from '@openge/forge-archive-tar';

const path = 'docs/index.txt';
const result = await inspectTarArchive(await readFile('bundle.tgz'), {
  format: 'tgz',
  readFiles: [path],
  pathCaseSensitivity: 'case-insensitive',
  limits: { maxTarBytes: 32 * 1024 ** 2, maxRetainedBytes: 4096 },
});
for (const entry of result.entries) {
  if (entry.kind === 'file' && entry.path === path && entry.bytes) {
    console.log(entry.sha256, new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes));
  }
}
```

调用方显式传入 `tar` 或 `tgz`。输入为 `Uint8Array`，通过输入上限检查后复制视图范围。调用方仍须限制下载或读取文件时的内存开销。可传 `signal` 取消。

- `entries` 按归档顺序包含所有目录和普通文件。目录路径去掉尾斜杠。文件含 `uncompressedBytes` 和小写十六进制 `sha256`。仅 `readFiles` 按原样指定的普通文件附带 `bytes`，缺少任一项都会失败。
- `summary` 给出成员数、文件数、目录数及文件总字节数。`tarBytes` 包括头、元数据和填充。读取指定文件后仍检查后续条目和结束标记。
- 默认区分大小写。可用 `case-insensitive` 检查大小写冲突，文件选择仍精确匹配。调用方负责核对允许的文件、大小、期望摘要和来源。

## 支持范围和资源上限

支持常规八进制长度、UTF-8 路径、USTAR 前缀和 GNU 长文件名。PAX 局部记录可声明路径和与文件头一致的大小，允许常规时间、属主和注释信息。拒绝链接、设备、稀疏文件及无法解释的扩展。头校验和、数据填充、两个空结束块和随后的整块零填充均须有效。

`limits` 可按需覆盖 `tarArchiveDefaultLimits`，每项为正安全整数，恰好到限可读。

| 字段 | 默认上限 | 计量对象 |
| --- | --- | --- |
| `maxArchiveBytes` | 256 MiB | 传入视图 |
| `maxTarBytes` | 1 GiB | 完整 TAR 字节 |
| `maxMetadataBytes` | 1 MiB | 累计扩展记录内容 |
| `maxEntries` | 10 000 | 普通文件与目录总数 |
| `maxEntryBytes` | 1 GiB | 单文件内容 |
| `maxExpandedBytes` | 1 GiB | 所有文件内容之和 |
| `maxRetainedBytes` | 8 MiB | 指定文件保留的内容之和 |

失败时不返回部分结果。按 `TarArchiveError.code` 区分参数无效 `INVALID_OPTIONS`、编码损坏 `INVALID_GZIP` 或 `INVALID_TAR`、不支持的成员 `UNSUPPORTED_ENTRY`、路径或结构冲突 `UNSAFE_ARCHIVE`、超限 `LIMIT_EXCEEDED`、缺文件 `MEMBER_NOT_FOUND` 与取消 `ABORTED`。
