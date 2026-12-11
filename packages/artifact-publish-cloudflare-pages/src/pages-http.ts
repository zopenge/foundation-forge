import { ByteStreamError, closeByteSource, collectBytes, fromReadableStream } from '@openge/forge-byte-stream';
import type { ByteCleanup } from '@openge/forge-byte-stream';
import { PagesError } from './contracts.js';
import type { PagesLimits, PagesOwnedTransport, PagesSessionOptions } from './contracts.js';
import { object } from './validation.js';

type RequestOptions = {
  readonly path: string;
  readonly method: 'GET' | 'POST';
  readonly credential?: string;
  readonly body?: string | FormData;
  readonly allowMissing?: boolean;
};

type Envelope = Record<string, unknown>;

function withAbort<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const done = () => signal.removeEventListener('abort', stop);
    const stop = () => { done(); reject(new PagesError('REQUEST_UNCONFIRMED')); };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    void task.then(value => { done(); resolve(value); }, (cause: unknown) => { done(); reject(cause); });
  });
}

export function createPagesHttp(options: PagesSessionOptions, origin: string, limits: PagesLimits) {
  const controller = new AbortController();
  const ownerSignal = AbortSignal.any(options.signal ? [controller.signal, options.signal] : [controller.signal]);
  const { token, apiVersion, createTransport, onFailure, beforeRequest, authorize, afterResponse } = options;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,4096}$/u.test(token) || typeof createTransport !== 'function'
    || (apiVersion !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(apiVersion))) throw new PagesError('INPUT_INVALID');

  let transport: Promise<PagesOwnedTransport> | undefined;
  let shuttingDown: Promise<void> | undefined;
  let active: Promise<unknown> | undefined;
  const requests = new Set<Promise<unknown>>();
  let unsettled = false;
  let transportActive: number | null = 0;
  let calls = 0;

  function confirmBodyClosure(cleanup: ByteCleanup | undefined): void {
    if (!cleanup || cleanup.close.status === 'unverified' || cleanup.release.status === 'failed') unsettled = true;
  }

  async function discard(response: Response, reason: PagesError): Promise<void> {
    if (response.body) confirmBodyClosure(await closeByteSource(fromReadableStream(response.body), reason));
  }

  async function readEnvelope(response: Response, signal: AbortSignal): Promise<Envelope> {
    const { body, status } = response;
    const length = response.headers.get('content-length');
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (length !== null && (!/^\d+$/u.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > limits.maxResponseBytes)) {
      const error = new PagesError('RESPONSE_LIMIT', status);
      await discard(response, error);
      throw error;
    }
    if (!body || type !== 'application/json') {
      const error = new PagesError('RESPONSE_INVALID', status);
      await discard(response, error);
      throw error;
    }
    let bytes: Uint8Array;
    try {
      bytes = await collectBytes(fromReadableStream(body), { maxBytes: limits.maxResponseBytes, signal });
    } catch (cause) {
      confirmBodyClosure(cause instanceof ByteStreamError ? cause.cleanup : undefined);
      throw new PagesError(cause instanceof ByteStreamError && cause.code === 'LIMIT_EXCEEDED'
        ? 'RESPONSE_LIMIT' : 'REQUEST_UNCONFIRMED', status, cause);
    }
    try {
      const result = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (result?.success === true && (result.errors === undefined || (Array.isArray(result.errors) && result.errors.length === 0))) return result;
    } catch (cause) {
      throw new PagesError('RESPONSE_INVALID', status, cause);
    }
    throw new PagesError('RESPONSE_INVALID', status);
  }

  async function getTransport(): Promise<PagesOwnedTransport> {
    transport ??= Promise.resolve().then(() => createTransport.call(options, { signal: ownerSignal })).then(selected => {
      if (!selected || typeof selected.fetch !== 'function' || typeof selected.close !== 'function') throw new PagesError('TRANSPORT_INVALID');
      return selected;
    }).catch((cause: unknown) => {
      unsettled = true;
      throw new PagesError('TRANSPORT_INVALID', undefined, cause);
    });
    return transport;
  }

  function request<T>(input: RequestOptions, callerSignal: AbortSignal, parse: (value: Envelope | undefined) => T): Promise<T> {
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(limits.requestTimeoutMilliseconds)]);
    let submitted = false;
    const pending = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      if (calls >= limits.maxRequests) throw new PagesError('REQUEST_LIMIT');
      await beforeRequest?.call(options, signal);
      signal.throwIfAborted();
      const selected = await getTransport();
      signal.throwIfAborted();
      const headers = new Headers({ authorization: 'Bearer ' + (input.credential ?? token), accept: 'application/json' });
      if (apiVersion !== undefined) headers.set('api-version', apiVersion);
      if (typeof input.body === 'string') headers.set('content-type', 'application/json');
      const authorized = authorize?.call(options);
      if (authorized !== undefined) await authorized;
      signal.throwIfAborted();
      calls += 1;
      submitted = true;
      const response = await selected.fetch(origin + '/client/v4' + input.path, {
        method: input.method, redirect: 'manual', credentials: 'omit', cache: 'no-store', signal, headers,
        ...(input.body !== undefined ? { body: input.body } : {}),
      });
      const { status } = response;
      const error = signal.aborted ? new PagesError('REQUEST_UNCONFIRMED', status)
        : response.redirected || response.type === 'opaqueredirect' || (status >= 300 && status < 400)
          ? new PagesError('REDIRECT_REFUSED', status)
          : status === 402 || status === 429 ? new PagesError('QUOTA_PAUSED', status)
            : status < 200 || status >= 300 ? new PagesError('RESPONSE_INVALID', status) : undefined;
      if (error) {
        await discard(response, error);
        if (!signal.aborted) await afterResponse?.call(options, signal);
        if (status === 404 && input.allowMissing === true && error.code === 'RESPONSE_INVALID') return parse(undefined);
        throw error;
      }
      const value = await readEnvelope(response, signal);
      await afterResponse?.call(options, signal);
      signal.throwIfAborted();
      return parse(value);
    }).catch(async (cause: unknown) => {
      if (!submitted) throw cause;
      const error = cause instanceof PagesError ? cause : new PagesError('REQUEST_UNCONFIRMED', undefined, cause);
      try { await onFailure?.call(options, error); }
      catch (failure) { throw new PagesError(error.code, error.status, new AggregateError([error, failure])); }
      throw error;
    });
    requests.add(pending);
    const done = () => requests.delete(pending);
    void pending.then(done, done);
    return withAbort(pending, signal);
  }

  function run<T>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (controller.signal.aborted) return Promise.reject(new PagesError('SESSION_CLOSED'));
    if (active || requests.size) return Promise.reject(new PagesError('REQUEST_UNCONFIRMED'));
    const combined = signal ? AbortSignal.any([ownerSignal, signal]) : ownerSignal;
    const task = Promise.resolve().then(() => {
      if (combined.aborted) throw new PagesError('REQUEST_UNCONFIRMED');
      return work(combined);
    });
    active = task;
    const done = () => { active = undefined; };
    void task.then(done, done);
    return withAbort(task, combined);
  }

  async function close({ timeoutMilliseconds }: { readonly timeoutMilliseconds: number }) {
    if (!Number.isSafeInteger(timeoutMilliseconds) || timeoutMilliseconds < 1 || timeoutMilliseconds > 300_000) {
      throw new PagesError('INPUT_INVALID');
    }
    controller.abort();
    shuttingDown ??= Promise.resolve().then(async () => {
      try {
        const selected = await transport;
        if (!selected) return;
        const receipt = await selected.close();
        if (receipt?.status !== 'closed' || receipt.activeRequests !== 0) {
          unsettled = true;
          const count = receipt?.activeRequests;
          transportActive = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : null;
        }
      } catch {
        unsettled = true;
        transportActive = null;
      }
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const drained = Promise.allSettled([shuttingDown, active, ...requests]).then(() => true);
      const ended = await Promise.race([drained, new Promise<boolean>(resolve => {
        timeout = setTimeout(() => resolve(false), timeoutMilliseconds);
      })]);
      const localActive = Math.max(Number(active !== undefined), requests.size);
      const activeRequests = transportActive === null || ((!ended || unsettled) && localActive === 0)
        ? null : localActive + transportActive;
      return { status: ended && !unsettled && activeRequests === 0 ? 'closed' as const : 'unconfirmed' as const, activeRequests };
    } finally {
      clearTimeout(timeout);
    }
  }

  return { run, request, close, get requestCount() { return calls; } };
}
