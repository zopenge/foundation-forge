export interface ConcurrentBatchOptions {
  readonly concurrency: number;
  readonly signal?: AbortSignal | undefined;
}

export class ConcurrentBatchError extends RangeError {
  readonly code = 'INVALID_CONCURRENCY';
  constructor() {
    super('INVALID_CONCURRENCY');
    this.name = 'ConcurrentBatchError';
  }
}

/** 固定输入顺序，首次失败或外部取消后停止派发，并等待已启动的访问全部结束。 */
export async function forEachConcurrent<T>(
  items: readonly T[],
  { concurrency, signal }: ConcurrentBatchOptions,
  visit: (item: T, signal: AbortSignal) => void | PromiseLike<void>,
): Promise<void> {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new ConcurrentBatchError();
  signal?.throwIfAborted();
  if (!items.length) return;

  const stop = new AbortController();
  const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const pending = items.slice().values();
  let failure: { reason: unknown } | undefined;
  async function worker() {
    while (!active.aborted) {
      const next = pending.next();
      if (next.done) return;
      try {
        await visit(next.value, active);
      } catch (reason) {
        if (!active.aborted) {
          // abort(undefined) 会创建 AbortError，批次本身仍须返回原始拒绝原因。
          failure = { reason };
          stop.abort(reason);
        }
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, worker));
  if (failure) throw failure.reason;
  active.throwIfAborted();
}
