import { expect, it, vi } from 'vitest';
import { forEachConcurrent } from '../src/index.js';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

const items = Array.from({ length: 19 }, (_, index) => index);

it.each([2, 8])('keeps up to %i visits active and replaces a finished visit immediately', async concurrency => {
  const last = gate(), started: number[] = [];
  let active = 0, peak = 0;
  const batch = forEachConcurrent(items, { concurrency }, async item => {
    started.push(item);
    peak = Math.max(peak, ++active);
    if (item === 0) await last.wait;
    if (item === 18) last.open();
    await Promise.resolve();
    active--;
  });
  expect(started).toEqual(items.slice(0, concurrency));
  await batch;
  expect(started).toEqual(items);
  expect(peak).toBe(concurrency);
  expect(active).toBe(0);
});

it('keeps the original positions when a visit changes the input list', async () => {
  const values = [1, 2, 3], visited: number[] = [];
  await forEachConcurrent(values, { concurrency: 1 }, item => {
    visited.push(item);
    values.length = 0;
  });
  expect(visited).toEqual([1, 2, 3]);
});

it('processes duplicate values and undefined slots once per position', async () => {
  const visit = vi.fn(async () => {});
  await forEachConcurrent([], { concurrency: 3 }, visit);
  expect(visit).not.toHaveBeenCalled();
  await forEachConcurrent([undefined, undefined, 0, 0], { concurrency: 7 }, visit);
  expect(visit).toHaveBeenCalledTimes(4);
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid concurrency %s before starting', async concurrency => {
  const visit = vi.fn(async () => {});
  await expect(forEachConcurrent(items, { concurrency }, visit)).rejects.toMatchObject({ code: 'INVALID_CONCURRENCY' });
  expect(visit).not.toHaveBeenCalled();
});

it.each([2, 8])('aborts the other %i-way visits and waits for cleanup without masking the first failure', async concurrency => {
  const failure = new Error('primary'), cancelled = gate(), release = gate();
  const started: number[] = [], finished: number[] = [];
  const external = new AbortController();
  const result = forEachConcurrent(items, { concurrency, signal: external.signal }, async (item, signal) => {
    started.push(item);
    if (item === 0) throw failure;
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    expect(signal.reason).toBe(failure);
    cancelled.open();
    await release.wait;
    finished.push(item);
    throw new Error('secondary');
  }).catch((error: unknown) => ({ error, drained: finished.length }));
  await cancelled.wait;
  expect(external.signal.aborted).toBe(false);
  external.abort(new Error('late cancellation'));
  release.open();
  expect(await result).toEqual({ error: failure, drained: concurrency - 1 });
  expect(started).toEqual(items.slice(0, concurrency));
});

it('propagates external cancellation after started work settles and rejects pre-cancelled batches', async () => {
  const external = new AbortController(), finish = gate(), reason = new Error('stop');
  const options = { concurrency: 2, signal: external.signal };
  const events: string[] = [];
  const visit = vi.fn(async (_item: number, signal: AbortSignal) => {
    signal.addEventListener('abort', () => events.push('cancelled'), { once: true });
    await finish.wait;
    events.push('closed');
    throw new Error('late');
  });
  const batch = forEachConcurrent(items, options, visit).finally(() => events.push('settled'));
  external.abort(reason);
  expect(events).toEqual(['cancelled', 'cancelled']);
  finish.open();
  await expect(batch).rejects.toBe(reason);
  expect(events).toEqual(['cancelled', 'cancelled', 'closed', 'closed', 'settled']);
  await expect(forEachConcurrent(items, options, visit)).rejects.toBe(reason);
  expect(visit).toHaveBeenCalledTimes(2);
});

it('stops before a second visit on synchronous cancellation or a synchronous throw', async () => {
  const controller = new AbortController(), reason = new Error('stop');
  const cancel = vi.fn(() => controller.abort(reason));
  await expect(forEachConcurrent(items, { concurrency: 8, signal: controller.signal }, cancel)).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledOnce();
  const fail = vi.fn(() => { throw reason; });
  await expect(forEachConcurrent(items, { concurrency: 8 }, fail)).rejects.toBe(reason);
  expect(fail).toHaveBeenCalledOnce();
});

it('does not lose a rejection with an undefined reason', async () => {
  await expect(forEachConcurrent(items, { concurrency: 1 }, () => Promise.reject(undefined))).rejects.toBeUndefined();
});
