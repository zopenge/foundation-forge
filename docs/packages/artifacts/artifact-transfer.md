# `@openge/forge-artifact-transfer`

按实际收到的字节执行流式 SHA-256 校验、共享容量限制和目标提交。根入口和 HTTP Range 来源 `/http` 可以在浏览器、Worker 与 Node 中使用。显式的 `/node` 入口可从本地普通文件分块读取，或把已验证字节封存为一个命名暂存文件。

```sh
pnpm add @openge/forge-artifact-transfer
```

## 传输与读回

```ts
import {
  type ArtifactStreamSource, type ArtifactStreamSink, type ArtifactVerificationOptions,
  createArtifactTransferSession, transferArtifactStream, verifyArtifactStream,
} from '@openge/forge-artifact-transfer';

declare const source: ArtifactStreamSource, readBackSource: ArtifactStreamSource;
declare const sink: ArtifactStreamSink, signal: AbortSignal;
declare const expected: ArtifactVerificationOptions['expected'];
const session = createArtifactTransferSession({
  maxFiles: 16, maxConcurrentFiles: 2, maxChunkBytes: 64 * 1024,
  maxFileBytes: 64 * 1024 ** 2, maxTotalBytes: 128 * 1024 ** 2,
  timeoutMilliseconds: 30_000, closeTimeoutMilliseconds: 2000,
});
const receipt = await transferArtifactStream({ session, source, sink, expected, signal });
await verifyArtifactStream({ session, source: readBackSource, expected: receipt, signal });
```

每次传输调用一次 `source.open(signal, readBudget)`。源返回异步可迭代对象，每次产生一个 `Uint8Array`。只读属性 `readBudget.maxChunkBytes` 随本文件及整批的剩余额度更新，适配器应在每次分配和读取前取值。目标的 `write(bytes, signal)` 完成后才会读取下一块。调用前会检查真实视图边界、计入预算、复制当前块并更新摘要。每个 sink 只交给一个操作，目标应在写入结束后释放该块。只读验证同步处理当前块。

`commit(integrity, signal)` 在读完、验证长度及 SHA-256 后执行。它完成后，回执包含 `status: 'committed'`、实际 `byteLength` 和 64 位小写 `sha256`。其含义取决于 sink 的提交边界。使用 Node 暂存 sink 时，这表示指定的暂存文件已封存。读取来源的授权、业务清单以及向其他系统发布的顺序由调用方持有。

## 预算与关闭

同一 session 的所有传输与只读验证共享文件次数、并发和累计字节。准入失败时不会打开源。每个获准的尝试占用一次文件次数，已接受的字节在失败后仍计入累计值。超限块在复制和目标写入前被拒绝。预算取安全整数，文件与总字节预算允许为零。会话约束当前 JavaScript 运行环境，适配器负责约束来源预取及内部缓冲。

包消费测试固定校验恰好到限可提交、同一文件再多一字节不得写入、整批额度用尽后新文件不得写入。下面的仓库验收入口接受显式字节上限，以该数字和本机 Node 默认堆容量的较小者作为单文件及整批上限。它在独立 Node 子进程中检查 JS 已用堆 96 MiB、外部内存 64 MiB、进程峰值 RSS 128 MiB 三项验收阈值，任何一项超过即失败。

```sh
node --max-old-space-size=80 --max-semi-space-size=4 packages/artifact-transfer/package-consumer/verify-limits.mjs 4496293888
```

操作中止会通知正在进行的 I/O，调用迭代器的 `return()`（存在时），并等待正在进行的写入或提交实际结束，再按需调用一次 `abort(closeSignal)`。关闭有独立截止时间。一个适配器内同步执行、长期阻塞事件循环的代码须自行实现可中断的分块。

| 结果 | 调用方可据以判断的事实 |
| --- | --- |
| `CHUNK_BYTE_LIMIT`、`FILE_BYTE_LIMIT`、`TOTAL_BYTE_LIMIT` | 当前块超过对应预算，未写入该块 |
| `FILE_COUNT_LIMIT`、`CONCURRENCY_LIMIT` | 未获准打开本次传输 |
| `SOURCE_FAILED`、`INVALID_BYTES`、`INTEGRITY_MISMATCH` | 读取、字节类型或最终校验失败 |
| `WRITE_FAILED`、`COMMIT_UNKNOWN` | 目标报告失败，目标端可能已产生副作用 |
| `OPERATION_ABORTED`、`OPERATION_TIMEOUT` | 操作被外部取消或达到截止时间 |
| `INVALID_OPTIONS` | 配置、期望值、会话或 sink 所有权无效 |

`ArtifactTransferError.commit` 表示提交尚未开始、已经确认或结果未知。`cleanup` 为 `complete`、`failed` 或 `unknown`。关闭超时后，原 I/O 继续占用并发名额，直至确认所有相关操作已结束且关闭成功。明确的关闭失败保留该名额，以便调用方调查和恢复。错误只包含稳定状态，凭据、地址和 Provider 原始异常由调用方按自己的诊断规则管理。

## 显式 HTTP Range 来源

调用方提供已知长度、分片大小、请求并发上限和分片缓冲上限。下例中 `expected` 是可信的整文件 `{ byteLength, sha256 }`，`segmentSha256` 按同样的分片大小提前计算。

```ts
import { transferArtifactStream, type ArtifactStreamSink, type ArtifactVerificationOptions }
  from '@openge/forge-artifact-transfer';
import { createHttpRangeArtifactSource } from '@openge/forge-artifact-transfer/http';

declare const session: ArtifactVerificationOptions['session'];
declare const expected: ArtifactVerificationOptions['expected'];
declare const segmentSha256: readonly string[], url: URL, signal: AbortSignal;
declare const sink: ArtifactStreamSink;
const source = createHttpRangeArtifactSource({
  byteLength: expected.byteLength,
  segmentBytes: 1024 * 1024,
  maxConcurrentRequests: 4,
  maxBufferedBytes: 4 * 1024 * 1024,
  segmentSha256,
  request: ({ range, signal }) => fetch(url, {
    headers: { Range: range }, signal, credentials: 'omit', redirect: 'error',
  }),
});
await transferArtifactStream({ session, source, sink, expected, signal });
```

- `byteLength` 是完整制品的总字节数，取非负安全整数。`startOffset` 默认值为零，可取从零到 `byteLength` 的任意安全整数。起点等于总长时不发请求。分片大小、请求并发上限和缓冲上限须为正安全整数。末片只取剩余字节，`maxBufferedBytes` 至少能容纳第一个实际分片。
- 每次 `open` 按需规划连续分片。正在请求、等待前序分片和正在交付的分片都占用并发名额，按各自计划长度预留缓冲。逐片按序交付，依据最新的 `readBudget.maxChunkBytes` 切块，整片交付且下游继续拉取后才释放窗口。传输层自身的网络缓冲、目标写入副本及调用方保留的视图另计。
- `request({ index, range, signal })` 接收从零开始的分片编号、两端都包含的单区间头值（例如 `bytes=0-1023`）和取消信号。调用方发送对应的 GET 请求，移交尚未读取的 `Response`，在中止时终止 I/O。地址、凭据、镜像、缓存位置、重试及另行整文件下载均由调用方决定。来源不会把 200 当作分片，也不会自动补发请求。
- 只接受 206 和与绝对起点、终点及已知总长完全相符的 `Content-Range`。响应应为未压缩的字节表示，可见的 `Content-Encoding` 仅允许 `identity`，可见的 `Content-Length` 必须与分片长度一致。可选的 `expectedETag` 须为带双引号的强实体标签，逐片区分大小写精确匹配，缺失、弱标签或版本变化都会失败。省略时不检查标签。跨域服务须向浏览器暴露 `Content-Range` 及需要读取的 `ETag`、`Content-Encoding`。
- 无论是否声明长度，来源都按实际响应体逐块限额并检查 EOF。可选的 `segmentSha256` 从 `startOffset` 开始按请求顺序提供每片一个 64 位十六进制 SHA-256。每片首字节交付前先确认整片长度和配置的分片摘要。超长、短读、中断或摘要不符均不会交付该分片。
- 协议、读取或分片摘要错误在传输中报告 `SOURCE_FAILED`，整文件校验不符报告 `INTEGRITY_MISMATCH`。任一分片失败、外部取消或迭代提前关闭时，来源停止派发，通知其余请求取消，等待已发请求及迟到响应的清理。无法确认清理时沿用会话关闭语义。

### 从已保存的前缀续传

总长 10 字节，已保存前 3 字节，每片最多 4 字节。下一次 GET 发送 `Range: bytes=3-6`，接受原始响应中的 `Content-Range: bytes 3-6/10`。第二片为 `bytes=7-9`。调用方可按自己的条件请求策略发送 `If-Range`。

```ts
import { createHttpRangeArtifactSource } from '@openge/forge-artifact-transfer/http';

declare const url: URL;
const expectedETag = '"v1"';
const suffix = createHttpRangeArtifactSource({
  byteLength: 10, startOffset: 3, segmentBytes: 4,
  maxConcurrentRequests: 1, maxBufferedBytes: 4, expectedETag,
  request: ({ range, signal }) => fetch(url, {
    headers: { Range: range, 'If-Range': expectedETag }, signal, credentials: 'omit', redirect: 'error',
  }),
});
```

每次打开 `suffix` 只读取剩余 7 字节。分片编号仍从零开始，若传 `segmentSha256`，两项须分别覆盖字节 3–6 和 7–9。原来从零划分的分片边界可能不同。直接把 `suffix` 交给 `transferArtifactStream` 时，`expected` 和回执都只针对这 7 字节。调用方负责保存前缀、拼接、发布前使用可信整文件长度和 SHA-256 校验完整内容。可用 `verifyArtifactStream` 读回拼接后的制品。

### 单独计算区间和校验响应头

需要自行处理流式响应时，使用相同的区间计算和头部校验。下例中的 `HttpRangeResponse` 只要求状态码和 `headers.get(name)`。可以直接传入原始 `Response`，也可以提供大小写不敏感的头部读取器，缺失时返回 `null`。

```ts
import { assertHttpRangeResponse, planHttpRange, type HttpRangeResponse }
  from '@openge/forge-artifact-transfer/http';

const next = planHttpRange({ byteLength: 10, startOffset: 3, segmentBytes: 4 });
if (next) {
  const metadata: HttpRangeResponse = {
    status: 206,
    headers: new Headers({ 'Content-Range': 'bytes 3-6/10', 'Content-Length': '4', ETag: '"v1"' }),
  };
  assertHttpRangeResponse(next, metadata, '"v1"');
}
```

`planHttpRange` 在本例中返回 `{ start: 3, end: 6, length: 4, totalBytes: 10, range: 'bytes=3-6' }`。接收成功后可用 `end + 1` 计算下一片。到达末尾时返回 `undefined`。偏移越界、计划不一致或预期强标签格式无效时报告 `INVALID_OPTIONS`。

`assertHttpRangeResponse` 按上面的协议规则检查响应，成功返回 `void`，不匹配时抛出 `SOURCE_FAILED`。它不读取、锁定或关闭响应体。调用方自行管理实际字节限额、EOF、是否提前交付、取消与释放，以及遇到 200 后是否另行从头下载。

## 显式 Node 文件适配

下例还需安装 `@openge/forge-generated-artifacts`，文件系统实现的运行条件见[生成物发布](generated-artifacts.md)。

```ts
import { transferArtifactStream, type ArtifactVerificationOptions } from '@openge/forge-artifact-transfer';
import { createNodeArtifactSource, createNodeArtifactStagingSink } from '@openge/forge-artifact-transfer/node';
import { createLinuxDurableArtifactFilesystem } from '@openge/forge-generated-artifacts/node';

declare const session: ArtifactVerificationOptions['session'];
declare const expected: ArtifactVerificationOptions['expected'];
declare const rootDirectory: string;
const filesystem = await createLinuxDurableArtifactFilesystem();
const source = createNodeArtifactSource({ rootDirectory, path: 'incoming/source', chunkBytes: 65536 });
const sink = createNodeArtifactStagingSink({ filesystem, rootDirectory, path: 'staged/item', mode: 'exclusive' });
await transferArtifactStream({ session, source, sink, expected });
await filesystem.promoteStagedArtifact(rootDirectory, 'staged/item', 'published/item', { mode: 'exclusive' });
```

Windows 本地 NTFS 使用 `createWindowsNtfsDurableArtifactFilesystem()`。调用方显式提供持久根、文件名和读取块大小。Node 读源在分配缓冲前取配置块大小与会话所给预算的较小值。剩余文件或整批额度为零时只需一字节探测 EOF。读回检查真实路径、逐级目录和普通文件句柄身份。命名空间应由调用方独占控制，宿主对目录的写权限仍是并发替换场景的安全边界。适配器按需打开私有 pending 文件，空文件也会经过封存。校验失败时清理私有文件。已封存文件可以由另一进程重新打开，按消费者的持久化顺序提升为最终文件。[生成物持久化](generated-artifacts.md)
