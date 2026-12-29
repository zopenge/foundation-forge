import { expect, it } from 'vitest';
import { createPendingTasks } from '../src/index.js';

function gate() {
  let open!: () => void, fail!: (reason: unknown) => void;
  const task = new Promise<void>((resolve, reject) => { open = resolve; fail = reject; });
  return { task, open, fail };
}

it('tracks by promise identity, releases settled work without a drain, and is reusable', async () => {
  const { track, drain } = createPendingTasks();
  await drain();
  const task = Promise.resolve(42);
  expect(track(task)).toBe(task);
  expect(await task).toBe(42);
  await drain();
  const error = new Error('late failure');
  await expect(track(Promise.reject(error))).rejects.toBe(error);
  await drain();
});

it('counts distinct tasks and keeps scopes isolated', async () => {
  const left = createPendingTasks(), right = createPendingTasks();
  const a = gate(), b = gate();
  left.track(a.task);
  left.track(a.task);
  left.track(b.task);
  right.track(a.task);
  expect(left.size).toBe(2);
  expect(right.size).toBe(1);
  a.open();
  await right.drain();
  expect(right.size).toBe(0);
  expect(left.size).toBe(1);
  b.open();
  await b.task;
  expect(left.size).toBe(0);
});

it('waits for tasks added during settlement across multiple waves and concurrent drains', async () => {
  const tasks = createPendingTasks();
  const a = gate(), b = gate(), c = gate();
  const error = new Error('first task failed');
  const original = tasks.track(a.task);
  const finished: string[] = [];
  const one = tasks.drain().then(() => finished.push('one'));
  const two = tasks.drain().then(() => finished.push('two'));
  const added = original.catch(() => { tasks.track(b.task); });
  a.fail(error);
  await expect(original).rejects.toBe(error);
  await added;
  expect(tasks.size).toBe(1);
  expect(finished).toEqual([]);
  const last = b.task.then(() => { tasks.track(c.task); });
  b.open();
  await last;
  await Promise.resolve();
  expect(finished).toEqual([]);
  c.fail(new Error('last failure'));
  await Promise.all([one, two]);
  expect(finished).toEqual(['one', 'two']);
  expect(tasks.size).toBe(0);
});
