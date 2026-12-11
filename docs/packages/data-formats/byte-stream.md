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

- `maxBytes` 必填，取非负安全整数。`expectedBytes` 可选，也必须是非负安全整数且不超过预算，只可填调用方已确认的解码后准确长度。HTTP 长度头可能表示编码后的字节数。超预算先于准确长度错误判定，达到上限后继续检查 EOF。
- 收集结果是独立的 `Uint8Array` 视图。已知长度时使用单个目标缓冲区，未知长度时收到首个非空块才分配小容量并按需倍增，容量不超过预算。扩容时新旧缓冲区短暂共存，输入块及源自身的缓冲另计。使用返回的视图读取有效区间。
- `consumeBytes(source, options, onChunk)` 逐块调用同步回调，返回接收的字节数。只传递已通过边界检查的非空块。回调只在当次调用期间借用视图，需要保留时复制，后续失败不会撤销先前回调。
- `fromReadableStream` 和 `fromAsyncIterable` 分别显式适配对应输入。`ByteSource` 在操作开始后延迟获取 reader，reader 提供 `read` 及可选的 `cancel` 与同步 `release`。
- `ByteStreamError.code` 区分配置、额度、提前 EOF、超出精确长度、取消、读取、消费和释放失败。`cause` 可保留原始异常。有 reader 时 `cleanup` 记录是否发起取消、关闭结果及释放结果。提前退出只发起一次取消，最多等待一秒，独立执行释放。自然 EOF 单独记录，Web 取消兑现确认流关闭，迭代器 `return` 确认迭代器终结，超时或拒绝等情况记录关闭未确认。
- `closeByteSource(source, reason?)` 获取并清理未消费的 reader，返回清理结果。调用方负责解码、协议策略与错误映射。
