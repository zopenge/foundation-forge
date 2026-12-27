# @openge/forge-single-flight

Share one in-flight operation per key within a caller-owned instance. Each acquisition keeps the operation alive, even when nobody is waiting for a result. This dependency-free ESM package runs in Node.js 22.14+ and browsers with `AbortSignal.any` and `AbortSignal.throwIfAborted`.

```sh
pnpm add @openge/forge-single-flight
```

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

## Cancellation and cleanup

`createSingleFlight(work)` returns a `SingleFlight<Key, Value>`. Its `acquire(key)` method returns a `SingleFlightLease<Value>`. The first acquisition schedules `work(key, signal)` in a microtask. Releasing every lease before dispatch skips the call.

- `wait(signal?)` returns the shared result or rejects with the original failure. An already aborted signal or an abort during a pending wait rejects only that wait with the signal's reason. You can wait again. Handle each wait you start.
- `release()` drops one hold at most once. It returns `true` only when it releases the last hold on a pending operation and requests cancellation. Existing waits continue to observe the operation.
- `settled` fulfills with no value after the operation succeeds or fails. Await it for shutdown, then use `wait()` if you need the outcome. The worker must finish its own cleanup before settling. A worker that ignores cancellation can keep running indefinitely.

For callers that must confirm shutdown after the last release, use this pattern with the instance above.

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

Keys use JavaScript `Map` equality. Objects match by identity, and consumers share the same result by reference. Scope each instance and its keys to callers allowed to share results. Callers own authorization, priority, concurrency limits and caching. Settled operations leave the instance immediately. A new acquisition can start while an earlier cancelled operation is still cleaning up. A worker must never wait on its own key in the same instance.
