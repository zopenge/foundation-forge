# @openge/forge-concurrent-batch

Run a finite list of tasks with a concurrency limit. The dependency-free ESM entry supports Node.js 22.14+ and browsers with `AbortSignal.any` and `AbortSignal.throwIfAborted`.

```sh
pnpm add @openge/forge-concurrent-batch
```

```ts
import { forEachConcurrent } from '@openge/forge-concurrent-batch';

const results = new Map<string, string>();
await forEachConcurrent(['first', 'second', 'third'], { concurrency: 2 }, async (key, signal) => {
  const text = await new Blob([key]).text();
  signal.throwIfAborted();
  results.set(key, text);
});
```

`forEachConcurrent(items, { concurrency, signal? }, visit)` takes a shallow snapshot of the array. It starts visits in input order, including duplicates and undefined values. A free worker immediately takes the next position. Completion order can vary. The promise resolves to `void` after all visits finish. An invalid limit rejects with `ConcurrentBatchError` and code `INVALID_CONCURRENCY`. Use a positive safe integer.

The first observed failure or external abort stops new visits and signals active ones. The batch waits for all started visits to settle before rejecting with the original reason. A pre-aborted signal prevents any visit. A visit that ignores cancellation and never settles will keep the batch pending. Each visit owns its cleanup. Completed work is never rolled back or retried.
