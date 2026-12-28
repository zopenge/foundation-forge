# 固定批次的有限并发执行

`@openge/forge-concurrent-batch` 按位置执行一批任务，限制同时运行的数量。根入口是无运行时依赖的 ESM，适用于 Node.js 22.14 以上版本，以及支持 `AbortSignal.any` 与 `AbortSignal.throwIfAborted` 的浏览器。

```sh
pnpm add @openge/forge-concurrent-batch
```

```ts
import { forEachConcurrent, type ConcurrentBatchOptions } from '@openge/forge-concurrent-batch';

const options: ConcurrentBatchOptions = { concurrency: 2 };
const results = new Map<string, string>();
await forEachConcurrent(['a', 'b', 'c'], options, async (key, signal) => {
  const text = await new Blob([key]).text();
  signal.throwIfAborted();
  results.set(key, text);
});
```

函数浅复制输入数组，按原顺序启动访问，保留重复值和 `undefined`。任一访问结束即可启动下一项。完成顺序可能不同，全部成功后返回的 Promise 兑现为 `void`。并发上限必须是正安全整数，非法值以 `ConcurrentBatchError` 拒绝，错误码为 `INVALID_CONCURRENCY`。

可用 `options.signal` 取消整个批次。调用前已经取消时不会启动任何项。首次观察到失败或外部取消时，停止分配新任务并通知已启动的访问，等它们全部结束后再返回最初的拒绝原因。回调负责配合取消和释放资源。回调一直不结束时批次也会持续等待。已完成的工作不会自动回滚或重试。
