import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ReleaseStep } from '../src/index.js';
import { Execution, resolveInvocation } from '../src/node/execution.js';
import { managedFixture } from './helpers/managed-fixture.js';

const limits = { commandMs: 5000, deploymentMs: 1000, pollMs: 20, requestMs: 1000, maxOutputBytes: 4096 };
it.runIf(process.platform === 'win32')('resolves only the exact installed runtime selected by native pnpm', async () => {
  const f = await managedFixture();
  try {
    const bin = resolve(f.root, '.tools/pnpm/10.33.2/node_modules/pnpm/bin');
    await mkdir(bin, { recursive: true });
    await writeFile(resolve(bin, 'pnpm.cjs'), '');
    vi.stubEnv('npm_execpath', undefined).stubEnv('PATH', '').stubEnv('PNPM_HOME', f.root);
    for (const version of ['10.33.1', '../10.33.2', '10.33.2-beta']) {
      vi.stubEnv('npm_config_user_agent', 'pnpm/' + version);
      expect(() => resolveInvocation('pnpm', ['--version'])).toThrow('COMMAND_FAILED');
    }
    vi.stubEnv('npm_config_user_agent', 'pnpm/10.33.2 npm/? node/v24.0.0 win32 x64');
    const invocation = resolveInvocation('pnpm', ['--version']);
    expect(invocation.command).toBe(process.execPath);
    expect(invocation.args.slice(-2)).toEqual([resolve(bin, 'pnpm.cjs'), '--version']);
  } finally { vi.unstubAllEnvs(); await f.dispose(); }
});
it('classifies network errors without retaining the failed command output', async () => {
  const steps: ReleaseStep[] = [];
  const execution = new Execution(resolve(import.meta.dirname, '../../..'), { limits }, undefined, steps);
  const args = ['-e', 'console.error("UND_ERR_CONNECT_TIMEOUT sensitive-query");process.exitCode=1'];
  await expect(execution.run('prebuilt-create', { command: 'node', args }, 'VERCEL_API', undefined, undefined, false))
    .rejects.toHaveProperty('details', { step: 'prebuilt-create', termination: 'exit', exitCode: 1,
      createFailure: { network: 'UND_ERR_CONNECT_TIMEOUT' } });
  expect(steps).toEqual([]);
});
it('retains only bounded diagnostics from a failed create, never a proof from CLI text', async () => {
  const steps: ReleaseStep[] = [];
  const execution = new Execution(resolve(import.meta.dirname, '../../..'), { limits }, undefined, steps);
  const response = { status: 'error', reason: 'deploy_failed', message: 'token=PRIVATE (api-deployments-free-per-day)',
    requestId: 'https://hidden.example.invalid', error: { code: 'rate_limited' }, retryAfter: 120, next: 'SECRET' };
  const args = ['-e', 'console.log(JSON.stringify(' + JSON.stringify(response) + '));process.exitCode=1'];
  await expect(execution.run('prebuilt-create', { command: 'node', args }, 'VERCEL_API', undefined, undefined, false))
    .rejects.toHaveProperty('details', { step: 'prebuilt-create', termination: 'exit', exitCode: 1,
      createFailure: { reason: 'deploy_failed', code: 'rate_limited', limit: 'api-deployments-free-per-day', retryAfterSeconds: 120 } });
  expect(steps).toEqual([]);
});
it('classifies a real noninteractive CLI authentication failure without exposing credentials', async () => {
  const steps: ReleaseStep[] = [];
  const execution = new Execution(resolve(import.meta.dirname, '../../..'), { limits }, undefined, steps);
  await expect(execution.run('vercel-api', { command: 'node', args: ['-e', 'console.error("No existing credentials. Please login. token=HIDDEN");process.exit(1)'] }, 'VERCEL_API')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(JSON.stringify(steps)).not.toContain('HIDDEN');
});
it('terminates the real timed-out child process before returning its report', async () => {
  const steps: ReleaseStep[] = [];
  const execution = new Execution(resolve(import.meta.dirname, '../../..'), { limits }, undefined, steps);
  await expect(execution.run('timeout', { command: 'node', args: ['-e', 'console.log(process.pid);setInterval(()=>{},1000)'], timeoutMs: 1000 }, 'CHECK_FAILED')).rejects.toMatchObject({ code: 'COMMAND_TIMEOUT' });
  const pid = Number(steps[0]?.stdout?.trim()); expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
});
it('redacts credentials split across actual process writes in live output', async () => {
  const steps: ReleaseStep[] = []; const chunks: string[] = [];
  const execution = new Execution(resolve(import.meta.dirname, '../../..'), { limits }, undefined, steps);
  await execution.run('login-fixture', { command: 'node', args: ['-e', 'process.stdout.write("token=HID");setTimeout(()=>process.stdout.write("DEN\\nOpen https://example.invalid/device\\n"),100)'] }, 'AUTH_REQUIRED', undefined, undefined, true, text => chunks.push(text));
  expect(chunks.join('')).not.toContain('HID'); expect(chunks.join('')).toContain('Open https://example.invalid/device');
  expect(chunks.join('')).toContain('token=[REDACTED]\nOpen');
});
it('bounds live forwarding as well as captured output', async () => {
  const steps: ReleaseStep[] = []; const chunks: string[] = [];
  const execution = new Execution(resolve(import.meta.dirname, '../../..'), { limits }, undefined, steps);
  await execution.run('login-fixture', { command: 'node', args: ['-e', 'process.stdout.write(("visible line\\n").repeat(10000))'] }, 'AUTH_REQUIRED', undefined, undefined, true, text => chunks.push(text));
  expect(Buffer.byteLength(chunks.join(''))).toBeLessThanOrEqual(limits.maxOutputBytes);
  expect(chunks.join('')).toContain('visible line'); expect(steps[0]?.truncated).toBe(true);
});
