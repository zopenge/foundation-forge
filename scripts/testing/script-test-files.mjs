import { readdir } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../../', import.meta.url));

// 权重、quick 和 CI 统一使用 tests 内的相对路径。fixtures 下的崩溃样本绝不能独立执行。
export const scriptTestKey = (file, root = workspace) =>
  relative(resolve(root, 'scripts/tests'), file).split(sep).join('/');

export async function discoverScriptTestFiles(root = workspace) {
  const directory = resolve(root, 'scripts/tests');
  const files = [];
  for (const group of await readdir(directory, { withFileTypes: true })) {
    if (group.name === 'fixtures') continue;
    if (!group.isDirectory()) throw new Error('SCRIPT_TEST_GROUP_INVALID: ' + group.name);
    const parent = resolve(directory, group.name);
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (!entry.isFile()) throw new Error('SCRIPT_TEST_FILE_INVALID: ' + entry.name);
      if (entry.name.endsWith('.test.mjs')) files.push(resolve(parent, entry.name));
    }
  }
  return files.sort();
}
