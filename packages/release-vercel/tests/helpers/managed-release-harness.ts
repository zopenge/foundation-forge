import { realpath, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { runRelease } from '../../src/node.js';
import type { ReleaseConfig, ReleaseReport, RunReleaseOptions } from '../../src/contracts.js';
import { managedFixture } from './managed-fixture.js';
import { commandComponentSession, protocolComponentSlot, publicationComponentSession } from './component-session.js';
import { installReadQueryComponentExecution } from './component-command-runtime.mjs';
import { Execution } from '../../src/node/execution.js';
import { observeWindowsJobMembers } from '../../../process-control-node/tests/helpers/windows-job-observer.js';

declare module 'vitest' {
  interface TaskMeta {
    fixtureRoot?: string;
    fixtureCheckout?: { managedCommands: number; milliseconds: number };
  }
}

const componentCheckoutRoots = vi.hoisted(() => new Set<string>());
const checkoutPreparation = vi.hoisted(() => ({ managedCommands: 0, milliseconds: 0 }));
// 发布组件保留真实变更、应用命令、锁及状态证明；来源准入在专门用例和tarball消费者验证。
vi.mock('../../src/node/managed-process.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/node/managed-process.js')>();
  return { ...actual, createManagedSession: async (...args: Parameters<typeof actual.createManagedSession>) => {
    const [slot, command, signal] = args;
    if (!componentCheckoutRoots.has(slot.source.root)) return actual.createManagedSession(...args);
    const componentSlot = protocolComponentSlot(slot);
    return publicationComponentSession(await actual.createManagedSession(componentSlot, command, signal));
  } };
});
// 仅在测试结果元数据记录前置准备的成本；不增加成功路径同步日志或改变真实命令。
vi.mock('../../src/node/managed-checkout.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/node/managed-checkout.js')>();
  return { ...actual, prepareCheckout: async (session: Parameters<typeof actual.prepareCheckout>[0]) => {
    const started = performance.now(), before = session.state.processes.length;
    try { return await actual.prepareCheckout(componentCheckoutRoots.has(session.slot.source.root) ? commandComponentSession(session) : session); }
    finally { checkoutPreparation.managedCommands = session.state.processes.length - before; checkoutPreparation.milliseconds = performance.now() - started; }
  } };
});

const lifecycleFailures = vi.hoisted((): { phase: string; name: string; code?: string; reason?: string; syscall?: string; entry?: string }[] => []);
const commandFailures = vi.hoisted((): { durationMs: number; identityBudgetMs: number; owned: boolean; termination: string; operation?: string }[] => []);
const backendFailures = vi.hoisted((): { method: string; rootExited?: boolean; remainingMs?: number; code?: string; stage?: string; nativeCode?: number }[] => []);
const backendInjection = vi.hoisted(() => ({ armed: false }));
vi.mock('../../../process-control-node/dist/owned-scope/windows-job.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../process-control-node/dist/owned-scope/windows-job.js')>();
  const { wrapWindowsJobBackend } = await import('../../../process-control-node/tests/helpers/windows-job-backend-observer.mjs');
  return { ...actual, createWindowsJob: async () => {
    const backend = await actual.createWindowsJob();
    return wrapWindowsJobBackend({ ...backend, empty: async (...parameters: Parameters<typeof backend.empty>) => {
      const result = await backend.empty(...parameters);
      if (backendInjection.armed) {
        backendInjection.armed = false;
        throw Object.assign(new Error('controlled diagnostic injection'), {
          code: 'PROCESS_SCOPE_UNKNOWN', details: { stage: 'FIXTURE_BACKEND_REJECTION', nativeCode: 1234 },
        });
      }
      return result;
    } }, backendFailures);
  } };
});
function recordLifecycleFailure(phase: string, error: unknown): void {
  if (!error || typeof error !== 'object') { lifecycleFailures.push({ phase, name: typeof error }); return; }
  const code: unknown = Reflect.get(error, 'code'), details: unknown = Reflect.get(error, 'details');
  const reason: unknown = details && typeof details === 'object' ? Reflect.get(details, 'reason') : undefined;
  const safeCode = (value: unknown): value is string => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(value);
  const syscall: unknown = Reflect.get(error, 'syscall'), path: unknown = Reflect.get(error, 'path');
  const entry = typeof path === 'string' ? basename(path) : undefined;
  lifecycleFailures.push({ phase, name: error instanceof Error ? error.name : 'object',
    ...(safeCode(code) ? { code } : {}), ...(safeCode(reason) ? { reason } : {}),
    ...(typeof syscall === 'string' && ['open', 'rename', 'unlink', 'write', 'fsync'].includes(syscall) ? { syscall } : {}),
    ...(entry && ['state.json', '.state.json.next', 'terminal.json', '.terminal.json.next'].includes(entry) ? { entry } : {}) });
}
// 透传真实 runner 与状态写入，只为失败断言保留错误分类，不记录环境或原始 cause。
vi.mock('@openge/forge-command-runner/node', async importOriginal => {
  const actual = await importOriginal<typeof import('@openge/forge-command-runner/node')>();
  return { ...actual, createNodeCommandRunner: (...args: Parameters<typeof actual.createNodeCommandRunner>) => {
    const runner = actual.createNodeCommandRunner(...args);
    return { ...runner, run: async (...parameters: Parameters<typeof runner.run>) => {
      const result = await runner.run(...parameters);
      for (const diagnostic of result.diagnostics) recordLifecycleFailure(diagnostic.code, diagnostic.cause ?? { code: diagnostic.code });
      if (result.terminationReason !== 'exit') commandFailures.push({ durationMs: result.durationMs,
        identityBudgetMs: args[0].identityAcquisition.timeoutMs, owned: parameters[0].ownedScope !== undefined,
        termination: result.terminationReason,
        ...(parameters[0].command === 'git' && parameters[0].args?.[4] !== undefined ? { operation: parameters[0].args[4] } : {}) });
      return result;
    }, start: (...parameters: Parameters<typeof runner.start>) => {
      try {
        const running = runner.start(...parameters);
        return { ...running, result: running.result.catch((error: unknown) => { recordLifecycleFailure('command-result', error); throw error; }) };
      } catch (error) { recordLifecycleFailure('command-start', error); throw error; }
    } };
  } };
});
vi.mock('../../src/node/managed-state.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/node/managed-state.js')>();
  return { ...actual, createManagedStateStore: (...args: Parameters<typeof actual.createManagedStateStore>) => {
    const store = actual.createManagedStateStore(...args);
    return { ...store, writeState: async (...parameters: Parameters<typeof store.writeState>) => {
      try { return await store.writeState(...parameters); }
      catch (error) { recordLifecycleFailure('journal-write', error); throw error; }
    } };
  } };
});
export const managedReleaseDiagnostics = { checkoutPreparation, lifecycleFailures, commandFailures, backendFailures, backendInjection };
export let scopeObservation: Awaited<ReturnType<typeof observeWindowsJobMembers>> | undefined;
beforeEach(async () => {
  componentCheckoutRoots.clear();
  checkoutPreparation.managedCommands = 0; checkoutPreparation.milliseconds = 0;
  lifecycleFailures.length = 0;
  commandFailures.length = 0;
  backendFailures.length = 0;
  backendInjection.armed = false;
  if (process.platform === 'win32' && process.arch === 'x64') scopeObservation = await observeWindowsJobMembers();
});

const fixtures: Awaited<ReturnType<typeof managedFixture>>[] = [];
const pending = new Set<Promise<ReleaseReport>>(), controllers = new Set<AbortController>();
export async function run(options: RunReleaseOptions): Promise<ReleaseReport> {
  const controller = new AbortController(); controllers.add(controller);
  const task = runRelease({ ...options, signal: controller.signal }); pending.add(task);
  try { return await task; } finally { pending.delete(task); controllers.delete(controller); }
}
afterEach(async () => {
  try {
    for (const controller of controllers) controller.abort();
    await Promise.allSettled([...pending]);
    vi.unstubAllEnvs(); for (const f of fixtures.splice(0)) await f.dispose();
  } finally {
    restoreQueries?.(); restoreQueries = undefined;
    scopeObservation?.restore(); scopeObservation = undefined;
  }
});
let restoreQueries: (() => void) | undefined;
export const fixture = async (checkout: 'managed' | 'component' = 'managed') => {
  const f = await managedFixture(); fixtures.push(f);
  if (checkout === 'component') {
    const root = await realpath(f.cwd);
    componentCheckoutRoots.add(root);
    restoreQueries = installReadQueryComponentExecution(Execution, {
      fixtureManagementRoot: root, managementOnly: true, reuseSourceIdentity: true,
    });
  }
  return f;
};
export async function configure(f: Awaited<ReturnType<typeof fixture>>, changes: Partial<ReleaseConfig>): Promise<string> {
  Object.assign(f.config, changes); await writeFile(resolve(f.cwd, 'release.config.json'), JSON.stringify(f.config)); return f.commit();
}
