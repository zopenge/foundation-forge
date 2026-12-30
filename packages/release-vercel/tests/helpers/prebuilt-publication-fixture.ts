import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, vi } from 'vitest';
import type { ReleaseConfig, ReleaseTransport } from '../../src/contracts.js';

const boundary = vi.hoisted(() => ({ counter: '', mode: 'ok' }));
// 创建部署使用受控 Node 子进程。Git、槽位、锁、事务及关闭协议真实运行；指定夹具可复用同一状态的只读 Git 查询。
vi.mock('../../src/node/execution.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/node/execution.js')>();
  return { ...original, vercelInvocation: vi.fn((args: readonly string[]) => {
    if (args[0] !== '--global-config' || args[2] !== 'deploy') throw new Error('unexpected CLI operation in controlled-cloud fixture');
    return { command: process.execPath, args: [resolve(import.meta.dirname, 'prebuilt-cli.mjs'), boundary.counter, boundary.mode, ...args] };
  }) };
});
import { ReleaseError } from '../../src/node/errors.js';
import { Execution } from '../../src/node/execution.js';
import { managedFixture } from './managed-fixture.js';
import { installReadQueryComponentExecution } from './component-command-runtime.mjs';

const owned: Awaited<ReturnType<typeof managedFixture>>[] = [];
const restoreQueries: (() => void)[] = [];
afterEach(async () => {
  for (const restore of restoreQueries.splice(0).reverse()) restore();
  for (const fixture of owned.splice(0)) await fixture.dispose();
  boundary.counter = ''; boundary.mode = 'ok';
});

export function cacheFixtureManagementQueries(root: string) {
  if (process.platform === 'win32' || process.platform === 'linux') restoreQueries.push(installReadQueryComponentExecution(Execution, {
    fixtureManagementRoot: root, fixtureCheckoutRoot: resolve(root, 'state/release-slot/checkout'),
    managementOnly: true, reuseSourceIdentity: true,
  }));
}
async function fixture(withAlias = false,
  acceptance?: ReleaseConfig['acceptance'] | ((root: string, defaults: ReleaseConfig['acceptance']) => ReleaseConfig['acceptance']),
  completion?: ReleaseConfig['completion'],
  limits?: Pick<ReleaseConfig['limits'], 'deploymentMs'>) {
  const value = await managedFixture(({ root, config }) => {
    if (config.source.mode !== 'managed-commit') throw new Error('managed source required');
    const acceptanceChecks = typeof acceptance === 'function' ? acceptance(root, config.acceptance) : acceptance ?? config.acceptance;
    return { ignorePrebuiltOutput: true, config: {
      ...config, acceptance: acceptanceChecks, ...(completion ? { completion } : {}),
      limits: { ...config.limits, ...limits },
      delivery: { mode: 'prebuilt', maxFiles: 100, maxBytes: 1_048_576,
        ...(withAlias ? { versionAlias: { hostnameTemplate: 'fixture-{sha}.vercel.app' } } : {}),
        concurrencyControl: { mode: 'external-serialization', scope: 'fixture-project' },
        admission: [{ command: 'node', args: ['-e', 'process.exit(0)'] }] },
      source: { ...config.source, prepare: [{ command: 'node', args: ['-e',
        'const f=require("node:fs");f.mkdirSync(".vercel/output/static",{recursive:true});f.writeFileSync(".vercel/output/config.json",JSON.stringify({version:3}));f.writeFileSync(".vercel/output/static/index.html","candidate");'] }] },
    } };
  });
  owned.push(value);
  boundary.counter = resolve(value.root, 'create-count.txt');
  let aliased: string | undefined, promotions = 0, assignments = 0; const paths: string[] = [];
  const versionBindings = new Map<string, string>();
  const markers = new Map<string, Record<string, unknown>>(), jobs = new Map<string, string>();
  const hooks: { promote?: () => void; failPromotion?: boolean; alias?: () => void; versionRead?: () => void; project?: () => Promise<void>;
    deployment?: Readonly<Record<string, unknown>> } = {};
  const transport: ReleaseTransport = {
    api: async path => {
      paths.push(path);
      if (path.startsWith('/v9/projects/')) {
        await hooks.project?.();
        return { id: 'prj_fixture', accountId: 'team_fixture', link: null,
          ...(boundary.mode === 'rate-limited' ? { targets: { production: { id: 'dpl_previous' } } } : {}),
          ...(aliased ? { lastAliasRequest: { type: 'promote', jobStatus: jobs.get(aliased), toDeploymentId: aliased } } : {}) };
      }
      if (path.startsWith('/v13/deployments/dpl_candidate')) {
        const id = path.split('/')[3]?.split('?')[0]; if (!id) throw new Error('deployment ID required');
        if (!markers.has(id)) markers.set(id, JSON.parse(await readFile(resolve(value.cwd,
          'state/release-slot/checkout/state/forge-vercel-release/prebuilt/.vercel/output/static/.well-known/forge-prebuilt.json'), 'utf8')));
        return { id, ownerId: 'team_fixture', projectId: 'prj_fixture', target: 'production', source: 'cli', readyState: 'READY', url: `${id.slice(4)}.vercel.app`, ...hooks.deployment };
      }
      if (path.startsWith('/v4/aliases/')) {
        if (!aliased) throw new ReleaseError('ALIAS_MISMATCH');
        return { alias: 'fixture.example.invalid', projectId: 'prj_fixture', deploymentId: aliased };
      }
      throw new Error(`unexpected API request: ${path}`);
    },
    buildInfo: async url => {
      const parsed = new URL(url), id = parsed.hostname === 'fixture.example.invalid' ? aliased
        : versionBindings.get(parsed.hostname) ?? `dpl_${parsed.hostname.split('.')[0]}`;
      if (versionBindings.has(parsed.hostname)) hooks.versionRead?.();
      const marker = id ? markers.get(id) : undefined; if (!marker) throw new Error('unknown controlled deployment');
      return parsed.pathname === '/.well-known/forge-prebuilt.json' ? marker : { revision: marker.sourceSha };
    },
    promote: async id => { promotions++; aliased = id; jobs.set(id, hooks.failPromotion ? 'failed' : 'succeeded'); hooks.promote?.(); },
    ...(withAlias ? { versionAlias: {
      read: async (hostname: string) => { const deploymentId = versionBindings.get(hostname);
        return deploymentId ? { alias: hostname, projectId: 'prj_fixture', deploymentId, routing: 'direct' as const } : undefined; },
      assign: async (id: string, hostname: string) => { assignments++; versionBindings.set(hostname, id); hooks.alias?.();
        return { alias: hostname, uid: 'fixtureAlias' }; },
    } } : {}),
  };
  return { ...value, transport, hooks, paths, promotions: () => promotions,
    assignments: () => assignments, versionBindings,
    creates: async () => Number(await readFile(boundary.counter, 'utf8')) };
}

/** 阶段测试读取真实 Git；应用命令、写入和终止证明仍经过受管执行。 */
export async function fixtureWithComponentQueries(...args: Parameters<typeof fixture>) {
  const value = await fixture(...args);
  restoreQueries.push(installReadQueryComponentExecution(Execution, {
    readOnlyCheckoutStatus: true, fixtureManagementRoot: value.cwd, reuseSourceIdentity: true,
    fixtureCheckoutRoot: resolve(value.cwd, 'state/release-slot/checkout'),
  }));
  return value;
}

export { boundary, fixture };
