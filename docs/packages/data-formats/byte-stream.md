# 有界字节流

`@openge/forge-byte-stream` 提供中立的流式字节消费和有界收集。包无运行时依赖，支持 Web、Worker 和 Node.js 的 ESM 调用。

```ts
import { collectBytes, fromReadableStream } from '@openge/forge-byte-stream';

const stream = new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(Uint8Array.of(1, 2, 3));
    controller.close();
  },
});
const bytes = await collectBytes(fromReadableStream(stream), { maxBytes: 64, expectedBytes: 3 });
```

```sh
pnpm add @openge/forge-byte-stream
```

## 读取 HTTP 响应并处理取消

```ts
import { ByteStreamError, closeByteSource, collectBytes, fromReadableStream } from '@openge/forge-byte-stream';

async function readResponse(response: Response, signal: AbortSignal) {
  if (!response.body) return { status: 'missing' } as const;
  const source = fromReadableStream(response.body);
  if (!response.ok) {
    const cleanup = await closeByteSource(source);
    return { status: 'rejected', httpStatus: response.status, cleanup } as const;
  }
  try {
    const bytes = await collectBytes(source, { maxBytes: 1024 * 1024, signal });
    return { status: 'ok', bytes } as const;
  } catch (error) {
    if (!(error instanceof ByteStreamError)) throw error;
    return { status: 'failed', code: error.code, cleanup: error.cleanup } as const;
  }
}

const response = new Response('{"ready":true}');
const result = await readResponse(response, AbortSignal.timeout(5000));
if (result.status === 'ok') {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(result.bytes);
  // 需要拒绝重复键时，直接将 text 交给 parseJsonWithUniqueKeys。
}
```

已经接管的流由读取器负责关闭和释放。即使取消被拒绝，仍须检查 `cleanup.close` 和 `cleanup.release` 两个结果。调用方在读取前就拒绝响应时，使用 `closeByteSource` 放弃未消费的流。

## 逐块统计进度

```ts
import { consumeBytes, fromReadableStream } from '@openge/forge-byte-stream';

async function countBytes(body: ReadableStream<Uint8Array>, report: (loaded: number) => void) {
  let loaded = 0;
  return consumeBytes(fromReadableStream(body), { maxBytes: 8 * 1024 * 1024 }, chunk => {
    loaded += chunk.byteLength;
    report(loaded);
  });
}
```

上游可能多次写入同一个缓冲区。要在回调之后保留某块数据，使用 `new Uint8Array(chunk)` 创建独立副本。需要可等待的异步写入、背压和提交确认时，使用[制品传输](../artifacts/artifact-transfer.md)。

## 边界与错误

- `maxBytes` 必填，取非负安全整数。`expectedBytes` 可选，也必须是非负安全整数且不超过预算，只可填调用方已确认的解码后准确长度。HTTP 长度头可能表示编码后的字节数。超预算先于准确长度错误判定，达到上限后继续检查 EOF。
- 收集结果是独立的 `Uint8Array` 视图。已知长度时使用单个目标缓冲区，未知长度时收到首个非空块才分配小容量并按需倍增，容量不超过预算。扩容时新旧缓冲区短暂共存，输入块及源自身的缓冲另计。使用返回的视图读取有效区间。
- `consumeBytes(source, options, onChunk)` 逐块调用同步回调，返回接收的字节数。只传递已通过边界检查的非空块。回调只在当次调用期间借用视图，需要保留时复制，后续失败不会撤销先前回调。
- `fromReadableStream` 和 `fromAsyncIterable` 分别显式适配对应输入。`ByteSource` 在操作开始后延迟获取 reader，reader 提供 `read` 及可选的 `cancel` 与同步 `release`。
- `ByteStreamError.code` 区分配置、额度、提前 EOF、超出精确长度、取消、读取、消费和释放失败。`cause` 可保留原始异常。有 reader 时 `cleanup` 记录是否发起取消、关闭结果及释放结果。提前退出只发起一次取消，最多等待一秒，独立执行释放。自然 EOF 单独记录，Web 取消兑现确认流关闭，迭代器 `return` 确认迭代器终结，超时或拒绝等情况记录关闭未确认。
- `closeByteSource(source, reason?)` 获取并清理未消费的 reader，返回清理结果。调用方负责解码、协议策略与错误映射。
