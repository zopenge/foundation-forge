# 按键共享进行中的异步任务

`@openge/forge-single-flight` 让同一实例中的多个调用方共用一次异步操作。预取方可以先持有任务，等后续读取方接手。包无运行时依赖，根入口为 ESM，适用于 Node.js 22.14 及以上版本，以及支持 `AbortSignal.any` 和 `AbortSignal.throwIfAborted` 的浏览器。

```sh
pnpm add @openge/forge-single-flight
```

## 预取与接手

```ts
import { createSingleFlight } from '@openge/forge-single-flight';

const reads = createSingleFlight(async (source: Blob, signal) => {
  const text = await source.text();
  signal.throwIfAborted();
  return text;
});

const source = new Blob(['shared']);
const prefetch = reads.acquire(source);
const reader = reads.acquire(source);
prefetch.release();

try {
  const text = await reader.wait(); // "shared"
} finally {
  reader.release();
}
```

`createSingleFlight(work)` 创建私有的 `SingleFlight<Key, Value>` 实例。首次 `acquire(key)` 登记任务，在微任务中调用 `work(key, signal)`。同键的每次获取都返回独立的 `SingleFlightLease<Value>`。启动前已全部释放时，跳过工作函数，等待以 `AbortError` 拒绝。

## 分开处理等待、释放与收尾

下面沿用上例的 `reads`。调用方若要求在最后释放后确认底层结束，可以在 `finally` 中等待。若只需尽快响应取消，调用 `release()` 即可。

```ts
async function read(source: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  const lease = reads.acquire(source);
  try {
    return await lease.wait(signal);
  } finally {
    if (lease.release()) await lease.settled;
  }
}
```

| 操作 | 可观察结果 |
| --- | --- |
| `wait(signal?)` | 返回共享结果。工作函数同步抛出或异步拒绝时保留原始原因。信号已取消或在等待中取消时，仅本次等待以 `signal.reason` 拒绝，持有权保留，可再次等待。调用方负责处理每次等待的拒绝。 |
| `release()` | 每份持有权只释放一次。仅当本次释放使进行中的任务失去最后一位持有者时，才移除登记、请求底层取消并返回 `true`。重复释放或任务已结束时返回 `false`。已经开始的等待继续观察任务结果。 |
| `settled` | 底层成功或失败后均兑现为 `undefined`。若还需要核对成功结果或失败原因，释放后仍可调用 `wait()`。 |

底层工作函数应将收到的信号传给支持取消的操作，等待自己负责的资源清理结束后再完成。示例中的 `Blob.text()` 只能读完后检查取消。若工作函数忽略取消且一直未结束，`settled` 也会一直等待。

## 共享边界

- 使用 JavaScript `Map` 的键相等规则。对象按引用匹配，输入与结果均不复制。应按授权范围隔离实例和键，由调用方决定键的构造、并发上限、优先级和结果缓存。
- 任务结束即移除登记，无全局状态或完成结果缓存。最后释放后，新任务可以在旧任务仍在清理时启动，旧任务迟到的完成不会移除新任务。
- 工作函数可以同步重入获取任务。避免在工作函数内等待同实例同键任务，否则会形成自我等待。
