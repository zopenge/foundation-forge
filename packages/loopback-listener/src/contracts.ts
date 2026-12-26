export interface LoopbackServer {
  readonly listening: boolean;
  listen(options: { host: '127.0.0.1'; port: number; exclusive: boolean }): unknown;
  once(event: 'listening', callback: () => void): unknown;
  once(event: 'error', callback: (error: Error) => void): unknown;
  off(event: 'listening', callback: () => void): unknown;
  off(event: 'error', callback: (error: Error) => void): unknown;
  close(callback: (error?: Error) => void): unknown;
}

export type RetryableBindError = 'EADDRINUSE' | 'EACCES';

export interface LoopbackListenOptions {
  readonly port?: number;
  readonly maxAttempts?: number;
  readonly retryOn?: readonly RetryableBindError[];
  readonly exclusive?: boolean;
  readonly signal?: AbortSignal;
  /** 只在自动选端口时调用，每次必须返回动态端口范围内的整数。 */
  readonly choosePort?: () => number;
}

export interface LoopbackBinding {
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly attempts: number;
}

export type LoopbackListenErrorCode = 'INVALID_OPTIONS' | 'ALREADY_LISTENING' | 'BIND_FAILED' | 'ABORTED' | 'CLOSE_FAILED';

export class LoopbackListenError extends Error {
  readonly systemCode: string | undefined;

  constructor(
    readonly code: LoopbackListenErrorCode,
    readonly attempts = 0,
    readonly port?: number,
    cause?: unknown,
  ) {
    super(code, { cause });
    this.name = 'LoopbackListenError';
    this.systemCode = cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
  }
}
