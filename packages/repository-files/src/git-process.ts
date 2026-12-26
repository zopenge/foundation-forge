import { execFile, spawn, type ExecFileException } from 'node:child_process';

import { repositoryFilesErrorCodes } from './contracts.js';
import { RepositoryFilesError } from './errors.js';

interface GitCommandOptions {
  readonly allowedExitCodes?: ReadonlySet<number>;
  readonly cwd: string;
  readonly input?: string;
  readonly signal?: AbortSignal;
}

export const maxGitOutputBytes = 16 * 1_024 * 1_024;

interface BoundedGitCommandOptions extends GitCommandOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly maxOutputBytes?: number;
  readonly strictUtf8?: boolean;
}

interface GitCommandResult {
  readonly stdout: string;
  readonly exitCode: number;
  readonly hasStderr: boolean;
}

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) {
    throw new RepositoryFilesError(
      repositoryFilesErrorCodes.operationAborted,
      {},
      signal.reason,
    );
  }
};

const toRepositoryFilesError = (
  error: unknown,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal | undefined,
): RepositoryFilesError => {
  if (signal?.aborted === true || isErrorCode(error, 'ABORT_ERR')) {
    return new RepositoryFilesError(
      repositoryFilesErrorCodes.operationAborted,
      { args, cwd },
      signal?.reason ?? error,
    );
  }
  if (isErrorCode(error, 'ENOENT')) {
    return new RepositoryFilesError(repositoryFilesErrorCodes.gitUnavailable, { args, cwd }, error);
  }
  const exitCode = readNumericErrorCode(error);
  return new RepositoryFilesError(
    repositoryFilesErrorCodes.gitCommandFailed,
    exitCode === undefined ? { args, cwd } : { args, cwd, exitCode },
    error,
  );
};

export const runGitCommand = async (
  args: readonly string[],
  options: GitCommandOptions,
): Promise<string> => {
  if (options.input !== undefined) {
    return runGitCommandWithInput(args, options);
  }
  return (await runBoundedGitCommand(args, options)).stdout;
};

export const runBoundedGitCommand = async (
  args: readonly string[],
  options: BoundedGitCommandOptions,
): Promise<GitCommandResult> => {
  throwIfAborted(options.signal);
  const maxBuffer = options.maxOutputBytes ?? maxGitOutputBytes;
  return new Promise((resolvePromise, rejectPromise) => {
    let outcome: { error: ExecFileException | null; stdout: Buffer; hasStderr: boolean } | undefined;
    let inputError: Error | undefined;
    const child = execFile('git', [...args], {
      cwd: options.cwd,
      encoding: 'buffer',
      maxBuffer,
      env: options.env,
      windowsHide: true,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }, (error, stdout, stderr) => { outcome = { error, stdout, hasStderr: stderr.length > 0 }; });
    if (options.input !== undefined) {
      child.stdin?.on('error', error => { inputError = error; });
      child.stdin?.end(options.input, 'utf8');
    }
    // AbortError 的 callback 可以早于真实关闭；清理只能发生在 close 屏障之后。
    child.once('close', () => {
      if (options.signal?.aborted) {
        rejectPromise(toRepositoryFilesError(outcome?.error ?? options.signal.reason, args, options.cwd, options.signal));
        return;
      }
      if (!outcome) {
        rejectPromise(new RepositoryFilesError(repositoryFilesErrorCodes.gitCommandFailed,
          { args, cwd: options.cwd, reason: 'COMMAND_RESULT_MISSING' }));
        return;
      }
      const { error, stdout, hasStderr } = outcome;
      if (options.maxOutputBytes !== undefined && isErrorCode(error, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) {
        rejectPromise(new RepositoryFilesError(repositoryFilesErrorCodes.gitOutputLimitExceeded,
          { args, cwd: options.cwd, maxOutputBytes: maxBuffer }, error));
        return;
      }
      const exitCode = readNumericErrorCode(error);
      if (error !== null && (exitCode === undefined || !options.allowedExitCodes?.has(exitCode))) {
        rejectPromise(toRepositoryFilesError(error, args, options.cwd, options.signal));
        return;
      }
      if (inputError) {
        rejectPromise(toRepositoryFilesError(inputError, args, options.cwd, options.signal));
        return;
      }
      try {
        const text = options.strictUtf8
          ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
          : stdout.toString('utf8');
        resolvePromise({ stdout: text, exitCode: exitCode ?? 0, hasStderr });
      } catch (cause) {
        rejectPromise(new RepositoryFilesError(repositoryFilesErrorCodes.invalidGitOutput,
          { args, cwd: options.cwd, reason: 'INVALID_UTF8' }, cause));
      }
    });
  });
};

const runGitCommandWithInput = (
  args: readonly string[],
  options: GitCommandOptions,
): Promise<string> => new Promise((resolvePromise, rejectPromise) => {
  throwIfAborted(options.signal);
  const child = spawn('git', [...args], {
    cwd: options.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let settled = false;
  let processFailed = false, processFailure: unknown, streamFailed = false, streamFailure: unknown;
  const recordStreamError = (error: unknown) => { if (!streamFailed) { streamFailed = true; streamFailure = error; } };
  const rejectOnce = (error: unknown): void => {
    if (settled) return;
    settled = true;
    rejectPromise(toRepositoryFilesError(error, args, options.cwd, options.signal));
  };
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  child.once('error', error => { processFailed = true; processFailure = error; });
  child.stdin.on('error', recordStreamError);
  child.stdout.on('error', recordStreamError); child.stderr.on('error', recordStreamError);
  child.once('close', (code) => {
    if (settled) return;
    if (options.signal?.aborted) { rejectOnce(options.signal.reason); return; }
    if (processFailed) { rejectOnce(processFailure); return; }
    if (streamFailed) { rejectOnce(streamFailure); return; }
    if (code !== 0 && (code === null || !options.allowedExitCodes?.has(code))) {
      rejectOnce(Object.assign(new Error(Buffer.concat(stderr).toString('utf8').trim()), { code }));
      return;
    }
    settled = true;
    resolvePromise(Buffer.concat(stdout).toString('utf8'));
  });
  child.stdin.end(options.input, 'utf8');
});

const isErrorCode = (error: unknown, expected: string): boolean => (
  typeof error === 'object'
  && error !== null
  && 'code' in error
  && error.code === expected
);

const readNumericErrorCode = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'number' ? error.code : undefined;
};
