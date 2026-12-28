import { ConcurrentBatchError, forEachConcurrent, type ConcurrentBatchOptions } from '@openge/forge-concurrent-batch';

const options: ConcurrentBatchOptions = { concurrency: 2, signal: new AbortController().signal };
const batch: Promise<void> = forEachConcurrent(['one', 'two'] as const, options, async (item, signal) => {
  signal.throwIfAborted();
  item.toUpperCase();
});
const code: 'INVALID_CONCURRENCY' = new ConcurrentBatchError().code;
export { batch, code };
