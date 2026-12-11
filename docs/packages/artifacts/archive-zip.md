# `@openge/forge-archive-zip`

运行时中立、只处理内存字节的确定性 ZIP32 Provider，并在解压前执行有界安全检查。

## 什么时候使用

适合需要可重复生成 ZIP、检查 ZIP 内容或在内存中安全解码 ZIP32，同时不希望依赖系统 `zip/unzip` 命令的场景。

不适合 ZIP64、加密 ZIP 或需要直接写入文件系统的解压流程。

## 安装

```sh
pnpm add @openge/forge-archive-zip
```

## 可用入口

- `@openge/forge-archive-zip`：唯一入口，runtime-neutral。

## 核心能力

- `encodeZipArchive` 生成确定性 ZIP32。文件可用自身 `compression` 覆盖默认压缩方式。
- `inspectZipArchive` 在展开之前核对中央目录、本地记录和资源限额，返回条目和计数。
- `decodeZipArchive` 同步解码，适合已有同步调用。
- `decodeZipArchiveAsync` 在浏览器等提供 `DecompressionStream('deflate-raw')` 的运行时分块解码，并在大块复制和 CRC 计算中让出执行权。
- `zipArchiveDefaultLimits` 与 `ZipArchiveError`。

## 快速使用

```ts
import { decodeZipArchiveAsync, encodeZipArchive } from '@openge/forge-archive-zip';

const archive = encodeZipArchive([
  { bytes: new TextEncoder().encode('hello'), kind: 'file', path: 'hello.txt' },
], { compression: 'deflate' });

const decoded = await decodeZipArchiveAsync(archive, {
  limits: { maxArchiveBytes: 8 * 1024 * 1024, maxEntryBytes: 2 * 1024 * 1024 },
  validateEntries(entries) {
    if (entries.some(entry => entry.path !== 'hello.txt')) throw new Error('UNEXPECTED_ENTRY');
  },
});
```

## 行为与限制

读取拒绝 ZIP64、加密、多卷、不支持的压缩方式和条目类型、危险额外字段及重复路径。本地与中央记录须一致。局部记录、数据和描述符必须相邻，且在中央目录前完整结束。UTF-8 文件名保留原始身份。条目数、单条与总展开大小在开始展开之前检查。两个解码入口都统计实际输出，并核对长度和 CRC。

路径冲突校验默认按原始拼写工作。编码、检查与解码可以将 `pathCaseSensitivity` 设为 `case-insensitive`，同时拒绝文件和各级目录的大小写变体。

可选 `validateEntries` 同步读取冻结的目录元数据，在分配展开缓冲和解压前应用调用方的文件白名单或元数据限额。输入数组必须在解码期间保持不变。返回的文件数组各自持有独立字节，异步解码仍接收完整 ZIP 并返回完整文件内容。分块解码控制交给解压器的输入与接收缓冲，运行时内部解压缓冲随实现而异。

下载、缓存、凭据、文件系统写入和产品制品语义不属于本包。

## 与其他 Foundation Forge 包的关系

解压前的 entry 安全规则复用 [`forge-archive-safety`](archive-safety.md)；更高层 [`forge-config-bundle`](config-bundle.md) 使用本包承载 manifest-backed 配置归档。
