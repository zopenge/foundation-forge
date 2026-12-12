import { Buffer } from 'node:buffer';
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';

/** 组件测试仍实时读取 Git；变更与未知指令不得绕过受管执行。 */
export function readOnlyGit(args) {
  const command = args[0];
  return ['ls-files', 'ls-tree', 'rev-parse', 'diff', 'cat-file', 'ls-remote', 'merge-base', 'show-ref', 'grep'].includes(command ?? '')
    || command === 'branch' && args[1] === '--show-current'
    || command === 'config' && ['--get', '--get-regexp'].includes(args[1] ?? '');
}

const checkoutStatus = 'status\0--porcelain=v2\0--branch\0--no-ahead-behind\0-z\0--untracked-files=all';
const fixtureManagementCommands = new Set([':(literal)state', ':(icase,literal)state']
  .map(pathspec => ['ls-files', '--cached', '--with-tree=HEAD', '-z', '--', pathspec].join('\0')));
const fixtureGitStatePaths = ['HEAD', 'refs/heads/dev', 'config', 'index'];
const fixtureObjectOverrides = ['commondir', 'refs/replace', 'objects/info/alternates'];
const fixtureEnvironmentOverrides = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SHALLOW_FILE', 'GIT_NAMESPACE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM',
]);
const fixtureIdentityCommands = new Set([
  ['rev-parse', 'HEAD'], ['rev-parse', '--verify', 'HEAD'], ['rev-parse', '--show-toplevel'],
  ['branch', '--show-current'], ['config', '--get', 'remote.origin.url'],
  ['config', '--get-regexp', '^remote\\.origin\\.(url|pushurl)$'],
].map(args => args.join('\0')));

function fixtureCommittedPath(args) {
  if (args[0] !== 'rev-parse' || args[1] !== '--verify') return false;
  const object = args.length === 3 ? args[2] : args.length === 4 && args[2] === '--quiet' ? args[3] : undefined;
  return typeof object === 'string' && /^[a-f0-9]{40}:(?:\.gitignore|release\.config\.json)$/u.test(object);
}

async function readFixtureGitState(root) {
  const configEnvironment = [];
  for (const [name, value] of Object.entries(process.env)) {
    const key = process.platform === 'win32' ? name.toUpperCase() : name;
    if (fixtureEnvironmentOverrides.has(key)) return undefined;
    if (key.startsWith('GIT_CONFIG_')) configEnvironment.push([key, value]);
  }
  // 克隆可能压缩远端引用；当前 dev 仍须为松散引用，替换对象的仓库始终实际查询。
  const [files, overrides, packedRefs] = await Promise.all([
    Promise.all(fixtureGitStatePaths.map(path => readFile(resolve(root, '.git', path)))).catch(() => undefined),
    Promise.all(fixtureObjectOverrides.map(path =>
      lstat(resolve(root, '.git', path)).then(() => true, error => error.code !== 'ENOENT'))),
    readFile(resolve(root, '.git', 'packed-refs')).catch(error => error.code === 'ENOENT' ? null : undefined),
  ]);
  const packedReplacement = packedRefs?.toString('utf8').split(/\r?\n/u).some(line => /\srefs\/replace\//iu.test(line));
  if (packedRefs !== undefined && !packedReplacement && !overrides.some(Boolean)
    && files?.[0].toString('utf8').trim() === 'ref: refs/heads/dev') {
    return { files, packedRefs, configEnvironment };
  }
}

/** 仅在测试子进程内安装；真实公共入口不变，push/fetch/应用命令保留原执行器。 */
export function installReadQueryComponentExecution(Execution, {
  readOnlyCheckoutStatus = false, fixtureManagementRoot, managementOnly = false, reuseSourceIdentity = false,
  checkoutComponentRoot, fixtureCheckoutRoot,
} = {}) {
  const git = Execution.prototype.git, streamGit = Execution.prototype.streamGit, observeCheckout = Execution.prototype.observeCheckout;
  const receiver = value => new Execution(value.cwd, value.config, value.signal, []);
  const useComponent = cwd => !managementOnly && (checkoutComponentRoot === undefined || cwd === checkoutComponentRoot);
  const caches = new Map();
  const reuseIdentity = cwd => reuseSourceIdentity && (cwd === fixtureManagementRoot || cwd === fixtureCheckoutRoot);
  async function readFixtureQuery(cwd, invocation, signal, read) {
    const state = await readFixtureGitState(cwd);
    if (!state) { caches.delete(cwd); return read(); }
    if (signal?.aborted) return read();
    let cache = caches.get(cwd);
    if (!isDeepStrictEqual(cache?.state, state)) {
      cache = { state, results: new Map() };
      caches.set(cwd, cache);
    }
    if (cache.results.has(invocation)) return cache.results.get(invocation);
    const result = await read(), current = await readFixtureGitState(cwd);
    if (cache === caches.get(cwd) && isDeepStrictEqual(state, current)) cache.results.set(invocation, result);
    return result;
  }
  if (!managementOnly || reuseSourceIdentity) Execution.prototype.git = async function (args) {
    const run = () => git.call(useComponent(this.cwd) && readOnlyGit(args) ? receiver(this) : this, args);
    const invocation = args.join('\0');
    if (!reuseIdentity(this.cwd) || !fixtureIdentityCommands.has(invocation) && !fixtureCommittedPath(args)) return run();
    return readFixtureQuery(this.cwd, invocation, this.signal, run);
  };
  Execution.prototype.streamGit = async function (args, consume, exitCodes) {
    const invocation = args.join('\0');
    const fixtureBlob = reuseIdentity(this.cwd) && args.length === 3 && args[0] === 'cat-file' && args[1] === 'blob'
      && /^[a-f0-9]{40}$/u.test(args[2]);
    if (exitCodes === undefined && (fixtureBlob || this.cwd === fixtureManagementRoot && fixtureManagementCommands.has(invocation))) {
      let streamed = false;
      const chunks = await readFixtureQuery(this.cwd, invocation, this.signal, async () => {
        streamed = true;
        const output = [];
        await streamGit.call(useComponent(this.cwd) ? receiver(this) : this, args, chunk => { output.push(Buffer.from(chunk)); consume(chunk); });
        return output;
      });
      if (!streamed) for (const chunk of chunks) consume(Buffer.from(chunk));
      return;
    }
    if (!useComponent(this.cwd)) return streamGit.call(this, args, consume, exitCodes);
    // 指定的状态查询保留实际读取和结果解析，禁止可选的 Git 索引刷新写入。
    if (readOnlyCheckoutStatus && invocation === checkoutStatus) {
      return streamGit.call(receiver(this), ['--no-optional-locks', ...args], consume, exitCodes);
    }
    return streamGit.call(readOnlyGit(args) ? receiver(this) : this, args, consume, exitCodes);
  };
  // 组件只接入部分查询；其余查询仍逐命令受管，不声明完整生产批次。
  if (!managementOnly) Execution.prototype.observeCheckout = function (operation) {
    return useComponent(this.cwd) ? operation() : observeCheckout.call(this, operation);
  };
  return () => { Execution.prototype.git = git; Execution.prototype.streamGit = streamGit; Execution.prototype.observeCheckout = observeCheckout; };
}
