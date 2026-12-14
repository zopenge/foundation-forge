import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const registry = 'https://registry.npmjs.org/pnpm';
const downloadDeadlineMs = 30_000;

async function download(fetchRegistry, url) {
  // 同一个期限覆盖响应头和随后读取的响应正文。
  const response = await fetchRegistry(url, {
    signal: globalThis.AbortSignal.timeout(downloadDeadlineMs),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('CI_PNPM_REGISTRY_HTTP_ERROR:' + response.status);
  }
  return response;
}

export async function installWindowsCiPnpm({
  repositoryRoot = process.cwd(),
  env = process.env,
  fetchRegistry = globalThis.fetch,
} = {}) {
  const { packageManager } = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'));
  const pin = typeof packageManager === 'string' ? /^pnpm@([1-9]\d*\.\d+\.\d+)$/u.exec(packageManager) : null;
  if (!pin) throw new Error('CI_PNPM_PIN_REQUIRED');
  const [, version] = pin;

  const { RUNNER_TEMP: runnerTemp, GITHUB_PATH: githubPath, GITHUB_ENV: githubEnv } = env;
  if (!runnerTemp || !githubPath || !githubEnv) throw new Error('CI_PNPM_RUNNER_ENV_REQUIRED');

  const tarball = registry + '/-/pnpm-' + version + '.tgz';
  const metadataResponse = await download(fetchRegistry, registry + '/' + version);
  const metadata = await metadataResponse.json();
  if (metadata?.name !== 'pnpm' || metadata.version !== version || metadata.dist?.tarball !== tarball) {
    throw new Error('CI_PNPM_REGISTRY_METADATA_INVALID');
  }

  const tarballResponse = await download(fetchRegistry, tarball);
  const bytes = new Uint8Array(await tarballResponse.arrayBuffer());
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  if (integrity !== metadata.dist.integrity) throw new Error('CI_PNPM_INTEGRITY_MISMATCH');

  const prefix = join(runnerTemp, 'foundation-ci-pnpm');
  const archive = join(prefix, 'pnpm.tgz');
  await mkdir(prefix);
  await writeFile(archive, bytes);
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
  const options = { encoding: 'utf8', windowsHide: true };
  const extracted = spawnSync(tar, ['-xzf', archive, '-C', prefix], options);
  if (extracted.status !== 0) throw new Error('CI_PNPM_EXTRACT_FAILED', { cause: extracted.error ?? extracted.stderr });

  const cli = join(prefix, 'package', 'bin', 'pnpm.cjs');
  const installed = spawnSync(process.execPath, [cli, '--version'], options);
  if (installed.status !== 0 || installed.stdout.trimEnd() !== version) {
    throw new Error('CI_PNPM_VERSION_MISMATCH', { cause: installed.error ?? (installed.stderr || installed.stdout) });
  }

  await writeFile(join(prefix, 'pnpm.cmd'), '@node "%~dp0package\\bin\\pnpm.cjs" %*\r\n@exit /b %errorlevel%\r\n', 'ascii');
  await appendFile(githubPath, prefix + '\n', 'utf8');
  await appendFile(githubEnv, 'npm_execpath=' + cli + '\n', 'utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await installWindowsCiPnpm();
}
