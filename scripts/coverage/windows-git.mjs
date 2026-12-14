import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

const inspectGit = (command, argument) => {
  const result = spawnSync(command, argument === '--exec-path'
    ? [argument] : ['version', '--build-options'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
  if (result.status !== 0 || !result.stdout.trim()) throw new Error('GIT_QUERY_FAILED');
  return result.stdout.trim();
};

// 只在覆盖率子进程中省去 Git for Windows 的 cmd/git.exe 启动器。显式重定向、自定义
// 布局或无法核对安装位置和构建标识时，继续使用调用方提供的原环境。
export function windowsCoverageEnvironment(env, { exists = existsSync, inspect = inspectGit } = {}) {
  const keys = Object.keys(env).filter(key => key.toUpperCase() === 'PATH');
  if (keys.length !== 1 || Object.keys(env).some(key => key.toUpperCase() === 'GIT_EXEC_PATH')) return env;
  const key = keys[0], paths = env[key].split(';');
  const index = paths.findIndex(dir => dir && exists(win32.join(dir, 'git.exe')));
  const shim = paths[index];
  if (!shim || !win32.isAbsolute(shim) || win32.basename(shim).toLowerCase() !== 'cmd') return env;
  try {
    const wrapper = win32.join(shim, 'git.exe'), root = win32.dirname(shim);
    const execPath = win32.normalize(inspect(wrapper, '--exec-path'));
    const prefix = win32.relative(root, execPath);
    if (!/^mingw(?:32|64)\\libexec\\git-core$/iu.test(prefix)) return env;
    const bin = win32.resolve(execPath, '../../bin'), binary = win32.join(bin, 'git.exe');
    if (!exists(binary) || win32.normalize(inspect(binary, '--exec-path')) !== execPath
      || inspect(wrapper, 'version') !== inspect(binary, 'version')) return env;
    paths.splice(index, 0, bin);
    return { ...env, [key]: paths.join(';') };
  } catch { return env; }
}
