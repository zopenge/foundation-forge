import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import type { ManagedSession } from '../../src/node/managed-session-contracts.js';

// 仅供零依赖的发布阶段夹具。真实 Git 建立独立 checkout，安装与受管查询日记分别由
// managed-install-policy、managed-resume、managed-checkout-observation 和已安装的消费者验证。
// 延迟装入命令适配器，使各文件的真实 runner 观察器先完成注册。
vi.mock('../../src/node/managed-process.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/node/managed-process.js')>();
  return { ...actual, createManagedSession: async (...args: Parameters<typeof actual.createManagedSession>) => {
    const { protocolComponentSlot } = await import('./component-session.js');
    const [slot, ...rest] = args;
    return actual.createManagedSession(protocolComponentSlot(slot), ...rest);
  } };
});

vi.mock('../../src/node/managed-checkout.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/node/managed-checkout.js')>();
  return {
    ...actual,
    prepareCheckout: async (session: ManagedSession) => {
      const { commandComponentSession } = await import('./component-session.js');
      await actual.prepareCheckout(commandComponentSession(session));
    },
    prepareEnvironment: async (session: ManagedSession, options?: { runPreparation?: boolean }) => {
      const { slot, execution } = session;
      const { source } = slot.source.config;
      const manifest = JSON.parse(await readFile(resolve(slot.paths.checkoutRoot, 'package.json'), 'utf8'));
      if (source.mode !== 'managed-commit' || manifest.name !== 'managed-fixture'
        || Object.keys(manifest).some(key => !['name', 'private', 'packageManager'].includes(key)))
        throw new Error('zero-dependency publication fixture required');
      await actual.assertCheckoutFrozen(session);
      if (options?.runPreparation === false) return;
      session.state.stage = 'prepare';
      await session.persist();
      for (const [index, check] of source.prepare.entries())
        await execution.run('prepare:' + index, check, 'COMMAND_FAILED');
      await actual.assertCheckoutFrozen(session);
    },
  };
});
