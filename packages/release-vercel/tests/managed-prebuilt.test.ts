import './helpers/publication-input.js';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runRelease, validateReleaseConfig } from '../src/node.js';
import { Execution } from '../src/node/execution.js';
import { assertRecordedPrebuiltArtifact } from '../src/node/prebuilt-artifact.js';
import { installReadQueryComponentExecution } from './helpers/component-command-runtime.mjs';
import { managedFixture } from './helpers/managed-fixture.js';

const build = 'const f=require("node:fs");f.mkdirSync(".vercel/output/static",{recursive:true});f.writeFileSync(".vercel/output/config.json",JSON.stringify({version:3}));f.writeFileSync(".vercel/output/static/index.html","candidate");';

async function prebuiltFixture() {
  const fixture = await managedFixture();
  if (process.platform !== 'win32' && process.platform !== 'linux') return fixture;
  const restore = installReadQueryComponentExecution(Execution, {
    fixtureManagementRoot: fixture.cwd, readOnlyCheckoutStatus: true, reuseSourceIdentity: true,
    fixtureCheckoutRoot: resolve(fixture.cwd, 'state/release-slot/checkout'),
  });
  return { ...fixture, async dispose() {
    try { restore(); } finally { await fixture.dispose(); }
  } };
}

describe('managed prebuilt lifecycle', () => {
  it('freezes the committed build with protected version metadata and closes every owned process without cloud writes', async () => {
    const fixture = await prebuiltFixture();
    try {
      if (fixture.config.source.mode !== 'managed-commit') throw new Error('managed source required');
      vi.stubEnv('FORGE_RELEASE_VERSION_URL', 'https://inherited.invalid');
      vi.stubEnv('FORGE_RELEASE_CONFIG_SHA256', 'f'.repeat(64));
      vi.stubEnv('FORGE_RELEASE_CANDIDATE_CONTEXT', '{"deploymentId":"dpl_inherited"}');
      const config = validateReleaseConfig({ ...fixture.config, delivery: { mode: 'prebuilt', maxFiles: 100, maxBytes: 1_048_576,
        versionAlias: { hostnameTemplate: 'fixture-{sha}.vercel.app' },
        concurrencyControl: { mode: 'external-serialization', scope: 'fixture-project' },
        admission: [{ command: 'node', args: ['-e', 'process.exit(0)'] }] },
      source: { ...fixture.config.source, prepare: [{ command: 'node', args: ['-e', build +
        'process.stdout.write(JSON.stringify({url:process.env.FORGE_RELEASE_VERSION_URL,config:process.env.FORGE_RELEASE_CONFIG_SHA256,context:process.env.FORGE_RELEASE_CANDIDATE_CONTEXT}))'] }] } });
      await writeFile(resolve(fixture.cwd, 'release.config.json'), JSON.stringify(config));
      await writeFile(resolve(fixture.cwd, '.gitignore'), 'tmp/\nstate/\nnode_modules/\n.vercel/\n');
      const sha = fixture.commit();
      const result = await runRelease({ command: 'check', cwd: fixture.cwd,
        transport: { api: async () => { throw new Error('check must not query the cloud'); },
          buildInfo: async () => { throw new Error('check must not fetch online'); } } });
      expect(result, JSON.stringify(result.error)).toMatchObject({ ok: true, candidateSha: sha, processes: { status: 'closed' },
        prebuilt: { sourceSha: sha, fileCount: 2, createEffect: 'not-attempted', promoteEffect: 'not-attempted' } });
      expect(JSON.parse(result.steps.find(step => step.name === 'prepare:0')?.stdout ?? '')).toEqual({
        url: `https://fixture-${sha}.vercel.app`, config: result.configSha256, context: '' });
      const state = JSON.parse(await readFile(resolve(fixture.cwd, 'state/release-slot/state.json'), 'utf8'));
      expect(state.prebuilt).toEqual(result.prebuilt);
      expect(state.processes).toContainEqual(expect.objectContaining({ name: 'prepare:0', status: 'closed' }));
      expect(state.processes.every((item: { status: string }) => item.status === 'closed')).toBe(true);
      expect(fixture.ref('dev')).toBe(fixture.initial);
      expect(fixture.ref('main')).toBe(fixture.initial);
      if (!result.executionRoot || !result.prebuilt) throw new Error('expected sealed checkout output');
      await assertRecordedPrebuiltArtifact(result.executionRoot, config, result.prebuilt);
    } finally { vi.unstubAllEnvs(); await fixture.dispose(); }
  }, 180_000);
});
