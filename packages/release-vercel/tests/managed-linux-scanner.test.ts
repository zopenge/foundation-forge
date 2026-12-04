import { execFile } from 'node:child_process';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { assertPathChain, measureManagedUsageOnce, scanManagedUsage } from '../src/node/managed-io.js';
import { LinuxManagedScanner } from '../src/node/managed-scan-client.js';
import { linuxScanFilesystem } from '../src/node/managed-scan-filesystem.js';
import { managedBudgetFixture } from './helpers/managed-budget-fixture.js';

const execute = promisify(execFile);
const scannerModule = pathToFileURL(resolve(import.meta.dirname, '../dist/node/managed-scan-client.js')).href;

describe.skipIf(process.platform !== 'linux')('Linux managed scan', () => {
  it('observes the same bytes, checks every scan afresh, and rejects an external symlink', async () => {
    const fixture = await managedBudgetFixture();
    const scanner = new LinuxManagedScanner();
    try {
      await mkdir(fixture.paths.checkoutRoot);
      const file = resolve(fixture.paths.checkoutRoot, 'data'), link = resolve(fixture.paths.checkoutRoot, 'link');
      await writeFile(file, 'initial bytes');
      await symlink('data', link);
      const baseline = await measureManagedUsageOnce(fixture.paths);
      expect((await scanner.scan(fixture.paths)).bytes).toBe(baseline.bytes);
      await writeFile(file, 'updated');
      expect((await scanner.scan(fixture.paths)).bytes).toBe(baseline.bytes - 6);
      await symlink(fixture.paths.sourceRoot, resolve(fixture.paths.checkoutRoot, 'external'));
      await expect(scanner.scan(fixture.paths)).rejects.toMatchObject({ code: 'BUDGET_UNKNOWN', details: { reason: 'EXTERNAL_LINK' } });
    } finally {
      try { await scanner.finish(); }
      finally { await fixture.lock.release(); await fixture.dispose(); }
    }
  });

  it('exits the publisher promptly after a blocked scanner is cancelled and rejects queued scans', async () => {
    const processCode = `
      import { spawn } from 'node:child_process';
      import { LinuxManagedScanner } from ${JSON.stringify(scannerModule)};
      const child = spawn(process.execPath, ['-e', \`
        process.on('message', () => {
          process.send({ type: 'progress', progress: { entriesVisited: 1, phase: 'entry' }, witness: {} });
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);
        });
      \`], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      const controller = new AbortController();
      const scanner = new LinuxManagedScanner(() => child);
      child.once('message', () => controller.abort());
      const settled = await Promise.allSettled([scanner.scan({}, controller.signal), scanner.scan({})]);
      console.log(JSON.stringify(settled.map(entry => [entry.reason?.code, entry.reason?.details?.reason])));
      scanner.close();
    `;
    const result = await execute(process.execPath, ['--input-type=module', '-e', processCode], { timeout: 4000 });
    expect(JSON.parse(result.stdout)).toEqual([
      ['BUDGET_UNKNOWN', 'OBSERVATION_DEADLINE'], ['BUDGET_UNKNOWN', 'OBSERVATION_DEADLINE'],
    ]);
  });

  it.skipIf(process.env.FORGE_LINUX_SCAN_BENCHMARK !== '1')('reports alternating full scans of the same large directory tree', { timeout: 120_000 }, async () => {
    const fixture = await managedBudgetFixture();
    const scanner = new LinuxManagedScanner();
    try {
      await mkdir(fixture.paths.checkoutRoot);
      for (let index = 0; index < 240; index++) {
        const directory = resolve(fixture.paths.checkoutRoot, `package-${index}`);
        await mkdir(directory);
        await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(resolve(directory, `file-${index}`), 'package bytes')));
        await symlink('file-0', resolve(directory, 'entry'));
      }
      const samples = [];
      for (const mode of ['async', 'isolated', 'isolated', 'async', 'async', 'isolated', 'isolated', 'async'] as const) {
        const started = performance.now();
        const result = mode === 'async' ? await measureManagedUsageOnce(fixture.paths) : await scanner.scan(fixture.paths);
        samples.push({ mode, ms: Math.round(performance.now() - started), bytes: result.bytes });
      }
      const fullMetadata = { ...linuxScanFilesystem };
      delete fullMetadata.readFileHint;
      for (const mode of ['full-metadata', 'file-size', 'file-size', 'full-metadata', 'full-metadata', 'file-size'] as const) {
        const started = performance.now();
        const result = await scanManagedUsage(fixture.paths, undefined, undefined,
          mode === 'full-metadata' ? fullMetadata : linuxScanFilesystem);
        samples.push({ mode, ms: Math.round(performance.now() - started), bytes: result.bytes });
      }
      expect(new Set(samples.map(sample => sample.bytes)).size).toBe(1);
      console.log(JSON.stringify({ entries: 48_481, platform: process.platform, node: process.version, samples }));
    } finally {
      try { await scanner.finish(); }
      finally { await fixture.lock.release(); await fixture.dispose(); }
    }
  });

  it.skipIf(process.env.FORGE_LINUX_SCAN_BENCHMARK !== '1')('compares both parent-path checks on the same nested artifact tree', { timeout: 120_000 }, async () => {
    const fixture = await managedBudgetFixture();
    try {
      const { checkoutRoot } = fixture.paths;
      const directories = Array.from({ length: 128 }, (_, index) =>
        resolve(checkoutRoot, `function-${index}/node_modules/.pnpm/package/node_modules/package/library/runtime`));
      for (const directory of directories) await mkdir(directory, { recursive: true });
      const paths = directories.flatMap(directory => Array.from({ length: 16 }, () => directory));
      const samples = [];
      for (const mode of ['prefixes', 'native', 'native', 'prefixes', 'prefixes', 'native', 'native', 'prefixes'] as const) {
        const started = performance.now();
        for (const path of paths) {
          if (mode === 'prefixes') await assertPathChain(checkoutRoot, path);
          else if (await realpath(path) !== path) throw new Error('fixture directory is not canonical');
        }
        samples.push({ mode, ms: Math.round(performance.now() - started) });
      }
      console.log(JSON.stringify({ parentChecks: paths.length, platform: process.platform, node: process.version, samples }));
    } finally { await fixture.lock.release(); await fixture.dispose(); }
  });
});
