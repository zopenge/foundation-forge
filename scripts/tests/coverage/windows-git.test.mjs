import assert from 'node:assert/strict';
import test from 'node:test';
import { windowsCoverageEnvironment } from '../../coverage/windows-git.mjs';

const shim = 'D:\\Git\\cmd', bin = 'D:\\Git\\mingw64\\bin';
const env = Object.freeze({ Path: 'D:\\Node;' + shim + ';D:\\Tools' });
const exists = name => name === shim + '\\git.exe' || name === bin + '\\git.exe';
const inspect = (_, arg) => arg === '--exec-path' ? 'D:/Git/mingw64/libexec/git-core' : 'same build';

test('Windows 覆盖率仅在专用子进程使用同一套 Git，保留原查找顺序和父环境', () => {
  const child = windowsCoverageEnvironment(env, { exists, inspect });
  assert.deepEqual(child, { Path: 'D:\\Node;' + bin + ';' + shim + ';D:\\Tools' });
  assert.equal(env.Path, 'D:\\Node;' + shim + ';D:\\Tools');
});

test('Git 被覆盖、不可验证或不同构建时保留调用方环境', () => {
  for (const opts of [
    { exists: () => true, inspect }, { exists: () => false, inspect },
    { exists, inspect: () => { throw new Error('unavailable'); } },
    { exists, inspect: (cmd, arg) => arg === '--exec-path' ? 'D:/Another/libexec/git-core' : 'other' },
    { exists, inspect: (cmd, arg) => arg === '--exec-path' ? inspect(cmd, arg) : cmd },
  ]) assert.equal(windowsCoverageEnvironment(env, opts), env);
  const redirected = { ...env, GIT_EXEC_PATH: 'D:\\other' };
  assert.equal(windowsCoverageEnvironment(redirected, { exists, inspect }), redirected);
});
