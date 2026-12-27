import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createSingleFlight, type SingleFlight, type SingleFlightLease } from '../src/index.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('single flight', () => {
  it('shares one result per in-flight key within a single instance and never caches it', async () => {
    const work = vi.fn(async (key: object) => ({ key }));
    const flights = createSingleFlight(work);
    const key = {};
    const first = flights.acquire(key);
    const second = flights.acquire(key);
    const otherKey = flights.acquire({});
    const otherInstance = createSingleFlight(work).acquire(key);
    const result = await first.wait();
    expect(result.key).toBe(key);
    expect(await second.wait()).toBe(result);
    expect(await otherKey.wait()).not.toBe(result);
    expect(await otherInstance.wait()).not.toBe(result);
    expect(work).toHaveBeenCalledTimes(3);

    const next = flights.acquire(key);
    expect(first.release()).toBe(false);
    const joined = flights.acquire(key);
    expect(await next.wait()).not.toBe(result);
    expect(await joined.wait()).toBe(await next.wait());
    expect(work).toHaveBeenCalledTimes(4);
    for (const lease of [second, otherKey, otherInstance, next, joined]) expect(lease.release()).toBe(false);
  });

  it('rejects an already cancelled wait and keeps its lease available', async () => {
    const flights = createSingleFlight(async (key: string) => key.length);
    const lease = flights.acquire('key');
    const reason = { code: 'STOP' };
    await expect(lease.wait(AbortSignal.abort(reason))).rejects.toBe(reason);
    await expect(lease.wait()).resolves.toBe(3);
    expect(lease.release()).toBe(false);
  });

  it('separates cancelling a wait, releasing a hold and confirming shutdown', async () => {
    const cleanup = deferred<undefined>();
    const started = deferred<AbortSignal>();
    const work = vi.fn((_key: string, signal: AbortSignal) => {
      started.resolve(signal);
      return cleanup.promise;
    });
    const flights = createSingleFlight(work);
    const prefetch = flights.acquire('a');
    const request = flights.acquire('a');
    const signal = await started.promise;
    const controller = new AbortController();
    const wait = request.wait(controller.signal);
    const reason = new Error('cancelled');
    controller.abort(reason);
    await expect(wait).rejects.toBe(reason);
    expect(work).toHaveBeenCalledTimes(1);
    expect(prefetch.release()).toBe(false);
    expect(prefetch.release()).toBe(false);
    expect(signal.aborted).toBe(false);

    const ended = vi.fn();
    const observed = request.settled.then(ended);
    expect(request.release()).toBe(true);
    expect(request.release()).toBe(false);
    expect(signal.aborted).toBe(true);
    await Promise.resolve();
    expect(ended).not.toHaveBeenCalled();
    cleanup.resolve(undefined);
    await observed;
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('lets a prefetch keep the work alive after a request aborts and releases', async () => {
    const pending = deferred<number>();
    const started = deferred<AbortSignal>();
    const flights = createSingleFlight((_key: string, signal) => {
      started.resolve(signal);
      return pending.promise;
    });
    const prefetch = flights.acquire('a');
    const request = flights.acquire('a');
    const signal = await started.promise;
    const controller = new AbortController();
    controller.signal.addEventListener('abort', event => event.stopImmediatePropagation());
    const interrupted = request.wait(controller.signal);
    const remaining = request.wait(new AbortController().signal);
    controller.abort(null);
    await expect(interrupted).rejects.toBeNull();
    expect(request.release()).toBe(false);
    expect(signal.aborted).toBe(false);
    pending.resolve(7);
    await expect(remaining).resolves.toBe(7);
    await expect(prefetch.wait()).resolves.toBe(7);
    expect(prefetch.release()).toBe(false);
    expect(signal.aborted).toBe(false);
  });

  it('skips work released before dispatch without disturbing a replacement', async () => {
    const work = vi.fn(async (key: string) => key);
    const flights = createSingleFlight(work);
    const old = flights.acquire('x');
    expect(old.release()).toBe(true);
    const replacement = flights.acquire('x');
    await expect(old.wait()).rejects.toMatchObject({ name: 'AbortError' });
    await expect(replacement.wait()).resolves.toBe('x');
    expect(work).toHaveBeenCalledTimes(1);
    expect(replacement.release()).toBe(false);
  });

  it('registers before synchronous reentry and preserves the original thrown value', async () => {
    const fault = { code: 'FAILED' };
    const joined = deferred<SingleFlightLease<number>>();
    let calls = 0;
    const flights: SingleFlight<string, number> = createSingleFlight((key: string) => {
      if (++calls > 1) return Promise.resolve(42);
      joined.resolve(flights.acquire(key));
      throw fault;
    });
    const first = flights.acquire('x');
    const second = await joined.promise;
    await expect(first.wait()).rejects.toBe(fault);
    await expect(second.wait(new AbortController().signal)).rejects.toBe(fault);
    expect(calls).toBe(1);
    expect(first.release()).toBe(false);
    expect(second.release()).toBe(false);
    const retry = flights.acquire('x');
    await expect(retry.wait()).resolves.toBe(42);
    expect(retry.release()).toBe(false);
  });

  it('detaches before abort reentry and keeps the replacement through late rejection', async () => {
    const old = deferred<number>();
    const next = deferred<number>();
    const ready = deferred<undefined>();
    const restarted = deferred<SingleFlightLease<number>>();
    let calls = 0;
    const flights: SingleFlight<string, number> = createSingleFlight((key: string, signal) => {
      if (++calls > 1) return next.promise;
      signal.addEventListener('abort', () => restarted.resolve(flights.acquire(key)), { once: true });
      ready.resolve(undefined);
      return old.promise;
    });
    const original = flights.acquire('a');
    await ready.promise;
    const waiting = original.wait(new AbortController().signal);
    expect(original.release()).toBe(true);
    const replacement = await restarted.promise;
    const fault = new Error('late rejection');
    old.reject(fault);
    await expect(waiting).rejects.toBe(fault);
    await original.settled;
    const joined = flights.acquire('a');
    next.resolve(8);
    await expect(replacement.wait()).resolves.toBe(8);
    await expect(joined.wait()).resolves.toBe(8);
    expect(calls).toBe(2);
    expect(replacement.release()).toBe(false);
    expect(joined.release()).toBe(false);
  });

  it('observes an unawaited prefetch rejection and still exposes it after settlement', async () => {
    const fault = new Error('failed');
    const flights = createSingleFlight(() => Promise.reject(fault));
    const lease = flights.acquire('x');
    await expect(lease.settled).resolves.toBeUndefined();
    await expect(lease.wait()).rejects.toBe(fault);
    expect(lease.release()).toBe(false);
  });

  it.each(['resolve', 'reject', 'abort'])('detaches the wait listener on %s', async mode => {
    const pending = deferred<number>();
    const lease = createSingleFlight(() => pending.promise).acquire('x');
    const controller = new AbortController();
    const local = AbortSignal.any([controller.signal]);
    const any = vi.spyOn(AbortSignal, 'any').mockReturnValueOnce(local);
    try {
      const waiting = lease.wait(controller.signal);
      expect(getEventListeners(local, 'abort')).toHaveLength(1);
      const reason = new Error('stopped');
      if (mode === 'abort') controller.abort(reason);
      if (mode === 'reject') pending.reject(reason);
      else pending.resolve(5);
      if (mode === 'resolve') await expect(waiting).resolves.toBe(5);
      else await expect(waiting).rejects.toBe(reason);
      expect(getEventListeners(local, 'abort')).toHaveLength(0);
      await lease.settled;
    } finally {
      any.mockRestore();
      lease.release();
    }
  });
});
