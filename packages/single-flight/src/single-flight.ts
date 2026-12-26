export interface SingleFlight<Key, Value> {
  acquire(key: Key): SingleFlightLease<Value>;
}

export interface SingleFlightLease<Value> {
  /** 取消信号只终止本次等待，保留任务的原始结果或拒绝原因。 */
  wait(signal?: AbortSignal): Promise<Value>;
  /** 仅在本次释放触发底层取消时返回 true。 */
  release(): boolean;
  /** 底层任务成功或失败后兑现，结果由 wait 获取。 */
  readonly settled: Promise<void>;
}

type Acquire<Value> = () => SingleFlightLease<Value>;

export function createSingleFlight<Key, Value>(
  work: (key: Key, signal: AbortSignal) => PromiseLike<Value>,
): SingleFlight<Key, Value> {
  const active = new Map<Key, Acquire<Value>>();
  return {
    acquire(key) {
      let hold = active.get(key);
      if (!hold) {
        hold = startFlight(signal => work(key, signal), () => {
          if (active.get(key) === hold) active.delete(key);
        });
        active.set(key, hold);
      }
      return hold();
    },
  };
}

function startFlight<Value>(
  work: (signal: AbortSignal) => PromiseLike<Value>,
  forget: () => void,
): Acquire<Value> {
  const controller = new AbortController();
  const waiters = new Set<() => void>();
  let holders = 0;
  let finished = false;

  // 先登记任务，再调用可能同步重入的工作函数。
  const result = Promise.resolve().then(() => {
    controller.signal.throwIfAborted();
    return work(controller.signal);
  });

  function finish() {
    finished = true;
    forget();
    for (const deliver of waiters) deliver();
    waiters.clear();
  }

  function wait(signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!signal || finished) return result;
    // 使用独立信号避免外部监听器阻止取消。取消后立即移除等待者，
    // 避免在长时间运行的任务上累积不可移除的 Promise 回调。
    return new Promise<Value>((resolve, reject) => {
      const local = AbortSignal.any([signal]);
      const abort = () => {
        waiters.delete(deliver);
        reject(local.reason);
      };
      const deliver = () => {
        local.removeEventListener('abort', abort);
        resolve(result);
      };
      local.addEventListener('abort', abort, { once: true });
      waiters.add(deliver);
    });
  }

  // 预取可以没有等待者，两种完成路径都在此回收。
  const settled = result.then(finish, finish);
  return () => {
    holders++;
    let released = false;
    return {
      settled,
      wait,
      release() {
        if (released || finished) return false;
        released = true;
        holders--;
        if (holders > 0) return false;
        forget();
        controller.abort();
        return true;
      },
    };
  };
}
