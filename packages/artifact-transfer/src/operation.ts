import { ArtifactTransferError, type ArtifactCleanupState, type ArtifactTransferErrorCode } from './contracts.js';

/** 一个操作仅保留当前的 I/O 和一个取消监听。关闭预算到期后仍跟踪原 I/O 的真实收尾。 */
export class TransferOperation {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly deadline: number;
  private yieldAt = performance.now() + 16;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly externalAbort = () => this.stop('OPERATION_ABORTED');
  pending: Promise<void> = Promise.resolve();
  providerCleanup: ArtifactCleanupState = 'complete';

  constructor(timeout: number, private readonly external?: AbortSignal) {
    this.deadline = performance.now() + timeout;
    this.timer = setTimeout(() => this.stop('OPERATION_TIMEOUT'), timeout);
    external?.addEventListener('abort', this.externalAbort, { once: true });
    if (external?.aborted) this.externalAbort();
  }

  stop(code: ArtifactTransferErrorCode) {
    if (!this.signal.aborted) this.controller.abort(new ArtifactTransferError(code));
  }

  check() {
    if (performance.now() >= this.deadline) this.stop('OPERATION_TIMEOUT');
    this.signal.throwIfAborted();
  }

  async yieldIfNeeded() {
    if (performance.now() < this.yieldAt) return;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    this.yieldAt = performance.now() + 16;
    this.check();
  }

  async run<T>(work: () => PromiseLike<T> | T, code: ArtifactTransferErrorCode): Promise<T> {
    this.check();
    const task = Promise.resolve().then(() => {
      this.check();
      return work();
    });
    this.pending = task.then(() => {}, error => {
      if (error instanceof ArtifactTransferError && (error.cleanup === 'failed' || error.cleanup === 'unknown')) {
        this.providerCleanup = error.cleanup;
      }
    });
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(this.signal.reason);
      this.signal.addEventListener('abort', stop, { once: true });
      const finish = () => this.signal.removeEventListener('abort', stop);
      task.then(value => { finish(); resolve(value); }, () => {
        finish();
        reject(this.signal.aborted ? this.signal.reason : new ArtifactTransferError(code));
      });
    });
  }

  detach() {
    clearTimeout(this.timer);
    this.external?.removeEventListener('abort', this.externalAbort);
  }
}

export function closeWithin(
  close: (signal: AbortSignal) => Promise<ArtifactCleanupState>, timeout: number, release: () => void,
): Promise<ArtifactCleanupState> {
  const controller = new AbortController();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      controller.abort();
      resolve('unknown');
    }, timeout);
    const finish = (state: ArtifactCleanupState) => {
      clearTimeout(timer);
      if (state === 'complete') release();
      resolve(state);
    };
    Promise.resolve().then(() => close(controller.signal)).then(finish, () => finish('failed'));
  });
}
