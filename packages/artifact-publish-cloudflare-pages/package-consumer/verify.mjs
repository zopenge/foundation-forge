import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';

const { PACKAGE_CONSUMER_ROOT: consumer, PACKAGE_CONSUMER_TOOLING_ROOT: tooling,
  PACKAGE_CONSUMER_TYPESCRIPT: tsc } = process.env;
assert.ok(consumer && tooling && tsc);
const requireTool = createRequire(join(tooling, 'package.json'));
const { build, stop } = requireTool('esbuild');
const { default: workerd, version } = requireTool('workerd');
const root = await mkdtemp(join(import.meta.dirname, 'pages-'));

try {
  const types = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.json', '--pretty', 'false'], {
    cwd: import.meta.dirname, encoding: 'utf8', windowsHide: true, timeout: 30_000,
  });
  assert.equal(types.status, 0, types.error?.message ?? types.stdout + types.stderr);
  const result = await build({ stdin: {
    contents: await readFile(join(import.meta.dirname, 'worker-entry.mjs'), 'utf8'),
    resolveDir: consumer, sourcefile: 'worker-entry.mjs',
  }, absWorkingDir: consumer, bundle: true, platform: 'browser', format: 'esm', metafile: true, write: false });
  for (const input of Object.keys(result.metafile.inputs).filter(path => path !== 'worker-entry.mjs')) {
    const path = relative(consumer, resolve(consumer, input));
    assert.ok(!isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\'), input);
  }
  assert.ok(Object.keys(result.metafile.inputs).some(path => path.includes('forge-byte-stream')));
  assert.deepEqual(Object.values(result.metafile.outputs).flatMap(output => output.imports), []);
  await writeFile(join(root, 'worker.mjs'), result.outputFiles[0].contents);
  await writeFile(join(root, 'config.capnp'), await readFile(join(import.meta.dirname, 'worker-config.capnp')));
  const tested = spawnSync(workerd, ['test', 'config.capnp'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  assert.equal(tested.status, 0, tested.error?.message ?? tested.stdout + tested.stderr);
  assert.match(tested.stdout + tested.stderr, /PASS/);
  process.stdout.write('Pages tarball verified in workerd ' + version + '.\n');
} finally {
  stop();
  await rm(root, { recursive: true, force: true });
}
