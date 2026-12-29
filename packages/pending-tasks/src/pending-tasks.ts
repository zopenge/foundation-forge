/** 只观察已启动的任务。登记、等待均不接管任务的结果、失败或取消。 */
export interface PendingTasks {
  readonly size: number;
  track<T>(task: Promise<T>): Promise<T>;
  drain(): Promise<void>;
}

export function createPendingTasks(): PendingTasks {
  const pending = new Set<Promise<unknown>>();
  return {
    get size() { return pending.size; },
    track<T>(task: Promise<T>) {
      if (!pending.has(task)) {
        pending.add(task);
        const release = () => { pending.delete(task); };
        void task.then(release, release);
      }
      return task;
    },
    async drain() {
      // 结算回调可能继续登记工作。每轮只等当前任务，直到没有下一批。
      while (pending.size) await Promise.allSettled(pending);
    },
  };
}
