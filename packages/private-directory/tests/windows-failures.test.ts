import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createWindowsNtfsPrivateDirectory } from '../src/index.js';

const fault = vi.hoisted(() => ({ active: false, closed: 0 }));
// 先真正关闭句柄，再模拟关闭返回失败，不为故障测试泄漏句柄。
vi.mock('koffi', async importOriginal => {
  const k = (await importOriginal<typeof import('koffi')>()).default;
  return { default: { ...k, load(name: string) {
    const lib = k.load(name);
    return { func(...signature: unknown[]) {
      const call = Reflect.apply(lib.func, lib, signature);
      if (!String(signature[0]).includes(' CloseHandle(')) return call;
      return (...args: unknown[]) => {
        const closed = Reflect.apply(call, lib, args);
        if (closed) fault.closed++;
        return fault.active ? 0 : closed;
      };
    } };
  } } };
});

it.runIf(process.platform === 'win32')('fails before the first write if parent handle closure cannot be confirmed', async () => {
  const base = resolve(import.meta.dirname, '../../../tmp');
  await mkdir(base, { recursive: true });
  const rootDirectory = await mkdtemp(join(base, 'pdc-'));
  try {
    const guard = await createWindowsNtfsPrivateDirectory();
    fault.closed = 0;
    fault.active = true;
    await expect(guard.ensure({ rootDirectory, name: 'leaf' })).rejects.toMatchObject({ code: 'CLOSURE_UNCONFIRMED' });
    expect(fault.closed).toBe(1);
    expect(await readdir(rootDirectory)).toEqual([]);
  } finally {
    fault.active = false;
    await rm(rootDirectory, { recursive: true, force: true });
  }
});
