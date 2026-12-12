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
const fixtureObjectOverrides = ['commondir', 'packed-refs', 'refs/replace', 'objects/info/alternates'];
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

async function readFixtureGitState(root) {
  const configEnvironment = [];
  for (const [name, value] of Object.entries(process.env)) {
    const key = process.platform === 'win32' ? name.toUpperCase() : name;
    if (fixtureEnvironmentOverrides.has(key)) return undefined;
    if (key.startsWith('GIT_CONFIG_')) configEnvironment.push([key, value]);
  }
  // 仅复用 managedFixture 的 dev 松散引用，其他形态仍执行原查询。
  const [files, overrides] = await Promise.all([
    Promise.all(fixtureGitStatePaths.map(path => readFile(resolve(root, '.git', path)))).catch(() => undefined),
    Promise.all(fixtureObjectOverrides.map(path =>
      lstat(resolve(root, '.git', path)).then(() => true, error => error.code !== 'ENOENT'))),
  ]);
  if (!overrides.some(Boolean) && files?.[0].toString('utf8').trim() === 'ref: refs/heads/dev') {
    return { files, configEnvironment };
  }
}

/** 仅在测试子进程内安装；真实公共入口不变，push/fetch/应用命令保留原执行器。 */
export function installReadQueryComponentExecution(Execution, {
  readOnlyCheckoutStatus = false, fixtureManagementRoot, managementOnly = false, reuseSourceIdentity = false,
  checkoutComponentRoot,
} = {}) {
  const git = Execution.prototype.git, streamGit = Execution.prototype.streamGit, observeCheckout = Execution.prototype.observeCheckout;
  const receiver = value => new Execution(value.cwd, value.config, value.signal, []);
  const useComponent = cwd => !managementOnly && (checkoutComponentRoot === undefined || cwd === checkoutComponentRoot);
  let previousStreamState, previousIdentity;
  const streamResults = new Map();
  const identityResults = new Map();
  if (!managementOnly || reuseSourceIdentity) Execution.prototype.git = async function (args) {
    const run = () => git.call(useComponent(this.cwd) && readOnlyGit(args) ? receiver(this) : this, args);
    const invocation = args.join('\0');
    if (!reuseSourceIdentity || this.cwd !== fixtureManagementRoot || !fixtureIdentityCommands.has(invocation)) return run();
    const state = await readFixtureGitState(this.cwd);
    if (!state || this.signal?.aborted) return run();
    if (!isDeepStrictEqual(previousIdentity, state)) {
      previousIdentity = state;
      identityResults.clear();
    }
    if (identityResults.has(invocation)) return identityResults.get(invocation);
    const cachedState = previousIdentity;
    const result = await run();
    const currentState = await readFixtureGitState(this.cwd);
    if (previousIdentity === cachedState && isDeepStrictEqual(state, currentState)) {
      identityResults.set(invocation, result);
    }
    return result;
  };
  Execution.prototype.streamGit = async function (args, consume, exitCodes) {
    const invocation = args.join('\0');
    const fixtureBlob = reuseSourceIdentity && args.length === 3 && args[0] === 'cat-file' && args[1] === 'blob'
      && /^[a-f0-9]{40}$/u.test(args[2]);
    if (this.cwd === fixtureManagementRoot && exitCodes === undefined
      && (fixtureBlob || fixtureManagementCommands.has(invocation))) {
      const input = await readFixtureGitState(this.cwd);
      if (!input || !isDeepStrictEqual(previousStreamState, input)) {
        previousStreamState = input;
        streamResults.clear();
      }
      if (input && !this.signal?.aborted) {
        const cached = streamResults.get(invocation);
        if (cached) {
          for (const chunk of cached) consume(Buffer.from(chunk));
          return;
        }
        const cachedState = previousStreamState;
        const output = [];
        await streamGit.call(useComponent(this.cwd) ? receiver(this) : this, args, chunk => { output.push(Buffer.from(chunk)); consume(chunk); });
        const currentState = await readFixtureGitState(this.cwd);
        if (previousStreamState === cachedState && isDeepStrictEqual(input, currentState)) {
          streamResults.set(invocation, output);
        }
        return;
      }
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
