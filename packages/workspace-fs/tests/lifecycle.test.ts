import { expect, test, vi } from 'vitest';
import { WorkspaceBase, WorkspaceError, type WorkspaceBackend } from '../src/index.js';

const capabilities = { synchronous: false, persistence: 'memory', maxFileBytes: null, quotaBytes: null } as const;
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function backend(): WorkspaceBackend {
  return { async read() { return Uint8Array.of(1); }, async write() {}, async mkdir() {}, async remove() {},
    async stat() { return 'file'; }, async list() { return []; }, async close() {} };
}

test('shares initialization, drains admitted operations and invalidates old handles after reopening', async () => {
  const entered = gate(), finish = gate(), closed = vi.fn(async () => {});
  const open = vi.fn(async () => ({ ...backend(), close: closed, async read() { entered.resolve(); await finish.promise; return Uint8Array.of(9); } }));
  const fs = new WorkspaceBase(capabilities, open);
  await Promise.all([fs.init(), fs.init()]);
  expect(open).toHaveBeenCalledTimes(1);
  const firstGeneration = fs.promises;
  const read = firstGeneration.readFile('/r');
  await entered.promise;
  const dispose = fs.dispose();
  expect(fs.state).toBe('disposing');
  await expect(firstGeneration.stat('r')).rejects.toMatchObject({ code: 'WORKSPACE_DISPOSING' });
  expect(closed).not.toHaveBeenCalled();
  finish.resolve();
  await expect(read).resolves.toEqual(Uint8Array.of(9));
  await dispose;
  expect(fs.state).toBe('idle');
  await fs.init();
  await expect(firstGeneration.readFile('/r')).rejects.toMatchObject({ code: 'WORKSPACE_NOT_READY' });
  await fs.dispose();
  expect(closed).toHaveBeenCalledTimes(2);
});

test('dispose during initialization prevents admission and closes the eventual backend exactly once', async () => {
  const opening = gate(), close = vi.fn(async () => {});
  const fs = new WorkspaceBase(capabilities, async () => { await opening.promise; return { ...backend(), close }; });
  const first = fs.init();
  const rejected = expect(first).rejects.toMatchObject({ code: 'WORKSPACE_DISPOSING' });
  const closing = fs.dispose(), closingAgain = fs.dispose();
  await expect(fs.promises.stat('/')).rejects.toMatchObject({ code: 'WORKSPACE_DISPOSING' });
  opening.resolve();
  await Promise.all([rejected, closing, closingAgain]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(fs.state).toBe('idle');
});

test('cleanup failure is observable and retryable without reopening the provider', async () => {
  const close = vi.fn(async () => {}).mockRejectedValueOnce(Error('private'));
  const open = vi.fn(async () => ({ ...backend(), close }));
  const fs = new WorkspaceBase(capabilities, open);
  await fs.init();
  await expect(fs.dispose()).rejects.toMatchObject({ code: 'WORKSPACE_CLEANUP_FAILED' });
  expect(fs.state).toBe('cleanup-failed');
  await expect(fs.init()).rejects.toBeInstanceOf(WorkspaceError);
  await expect(fs.promises.readFile('file')).rejects.toMatchObject({ code: 'WORKSPACE_CLEANUP_FAILED' });
  await fs.dispose();
  expect(open).toHaveBeenCalledOnce();
  expect(fs.state).toBe('idle');
});
