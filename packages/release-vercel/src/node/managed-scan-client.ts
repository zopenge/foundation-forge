import { AsyncLocalStorage } from 'node:async_hooks';
import { fork, type ChildProcess } from 'node:child_process';
import { ReleaseError } from './errors.js';
import type { ManagedUsageProgress } from './managed-io.js';
import type { ScanReply, ScanRequest, ScanUsage } from './managed-scan-channel.js';
import type { ScanFailureWitnessSnapshot } from './managed-scan-witness.js';
import type { ManagedPaths } from './managed-state-contracts.js';

const observationFailure = (reason: 'OBSERVATION_DEADLINE' | 'OBSERVATION_FAILED') => new ReleaseError('BUDGET_UNKNOWN', { reason });
const startScanner = () => fork(new URL(import.meta.resolve('#managed-scan-worker')), [], {
  env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
});

export class LinuxManagedScanner {
  private scanner?: ChildProcess;
  private queue = Promise.resolve();
  private failed?: ReleaseError;
  private stopActive?: (error: ReleaseError) => void;
  constructor(private readonly createScanner = startScanner) {}

  scan(paths: ManagedPaths, signal?: AbortSignal, progress?: ManagedUsageProgress): Promise<ScanUsage> {
    const cancelled = () => this.stop(observationFailure('OBSERVATION_DEADLINE'));
    if (signal?.aborted) cancelled();
    else signal?.addEventListener('abort', cancelled, { once: true });
    const result = this.queue.then(() => {
      if (this.failed) throw this.failed;
      return this.observe(paths, progress);
    });
    this.queue = result.then(() => {}, () => {});
    return result.finally(() => signal?.removeEventListener('abort', cancelled));
  }

  close(): void { this.stop(observationFailure('OBSERVATION_FAILED')); }

  async finish(): Promise<void> {
    const child = this.scanner;
    if (!child) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let exited!: () => void;
    try {
      const stopped = new Promise<void>((resolve, reject) => {
        exited = resolve;
        child.once('exit', exited);
        timer = setTimeout(() => reject(new ReleaseError('PROCESS_STATE_UNKNOWN', { reason: 'SCAN_EXIT_UNCONFIRMED' })), 1000);
      });
      this.close();
      await stopped;
    } finally {
      clearTimeout(timer);
      child.off('exit', exited);
    }
  }

  private start(): ChildProcess {
    const child = this.createScanner();
    this.scanner = child;
    const lost = () => { if (this.scanner === child) this.stop(observationFailure('OBSERVATION_FAILED')); };
    child.on('error', lost);
    child.once('exit', lost);
    child.once('disconnect', lost);
    return child;
  }

  private stop(error: ReleaseError): void {
    this.failed ??= error;
    this.stopActive?.(this.failed);
    const child = this.scanner;
    delete this.scanner;
    if (!child) return;
    // 父进程先拒绝准入，再关闭 IPC。同步系统调用阻塞时也不延迟诊断、取消或退出。
    child.channel?.unref();
    child.unref();
    if (child.connected) child.disconnect();
    child.kill('SIGKILL');
  }

  private observe(paths: ManagedPaths, progress?: ManagedUsageProgress): Promise<ScanUsage> {
    const child = this.scanner ?? this.start();
    let witness: ScanFailureWitnessSnapshot = {};
    progress?.failureWitness?.followRemote(rejected => rejected && !witness.selection
      ? { ...witness, selection: witness.first ? 'different' : 'unwitnessed' } : witness);
    return new Promise<ScanUsage>((resolve, reject) => {
      const clear = () => {
        child.off('message', receive);
        delete this.stopActive;
      };
      const receive = (value: ScanReply) => {
        if (this.scanner !== child) return;
        witness = value.witness;
        if (progress) Object.assign(progress, value.progress);
        if (value.type === 'progress') return;
        clear();
        if (value.type === 'result') resolve(value.usage);
        else reject(new ReleaseError(value.code, value.details));
      };
      this.stopActive = error => { clear(); reject(error); };
      child.on('message', receive);
      const request: ScanRequest = { paths, started: process.hrtime.bigint().toString() };
      child.send(request, error => { if (error) this.stop(observationFailure('OBSERVATION_FAILED')); });
    });
  }
}

const scanner = new AsyncLocalStorage<LinuxManagedScanner>();
export function currentManagedScanner(): LinuxManagedScanner | undefined { return scanner.getStore(); }
export async function withManagedScanner<T>(run: () => Promise<T>): Promise<T> {
  if (process.platform !== 'linux') return run();
  const owned = new LinuxManagedScanner();
  try { return await scanner.run(owned, run); }
  finally { owned.close(); }
}
