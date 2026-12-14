import { readdir, readFile, realpath, rename } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { ensureTestTemporaryDirectory } from '../shared/test-temporary-directory.mjs';

async function comparePackage(expected, installed, top = false) {
  const entries = await readdir(installed, { withFileTypes: true });
  const files = await readdir(expected, { withFileTypes: true });
  const contents = new Map(entries.map(entry => [entry.name, entry]));
  // pnpm 会在部分安装包下生成命令垫片。只接受包根目录下独立的 node_modules/.bin。
  if (top && contents.get('node_modules')?.isDirectory()) {
    const bins = await readdir(resolve(installed, 'node_modules'), { withFileTypes: true });
    if (bins.length === 1 && bins[0].name === '.bin' && bins[0].isDirectory()) contents.delete('node_modules');
  }
  if (contents.size !== files.length) throw new Error('CONSUMER_PACKAGE_DIFFERENT: ' + expected);
  for (const file of files) {
    const actual = contents.get(file.name);
    const left = resolve(expected, file.name), right = resolve(installed, file.name);
    if (file.isDirectory() && actual?.isDirectory()) await comparePackage(left, right);
    else if (!file.isFile() || !actual?.isFile() || !(await readFile(left)).equals(await readFile(right)))
      throw new Error('CONSUMER_PACKAGE_DIFFERENT: ' + file.name);
  }
}

// pnpm 10 的图哈希目录按 scope 分组，未带 scope 的包归入 @。仅在本地以同一
// 消费者复用第三方组。工作区所在组、入口链接和锁文件始终随本轮临时目录回收。
export async function openConsumerLinks({ repositoryRoot, consumerRoot, packages }) {
  const cache = await ensureTestTemporaryDirectory(repositoryRoot, resolve(repositoryRoot, 'tmp/check-cache/consumer-links'));
  const store = await ensureTestTemporaryDirectory(repositoryRoot, resolve(consumerRoot, 'links'));
  const group = name => name.startsWith('@') ? name.split('/')[0].toLowerCase() : '@';
  const excluded = new Set(packages.map(pkg => group(pkg.name)));
  async function transfer(from, to) {
    let count = 0;
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('@') || excluded.has(entry.name.toLowerCase())) continue;
      await rename(resolve(from, entry.name), resolve(to, entry.name));
      count++;
    }
    return count;
  }
  const reused = await transfer(cache, store);
  let verified = false;
  return {
    store, reused,
    async verify() {
      verified = false;
      for (const pkg of packages) {
        const actual = await realpath(resolve(consumerRoot, 'node_modules', pkg.name));
        const path = relative(store, actual);
        if (isAbsolute(path) || path.split(sep)[0].toLowerCase() !== group(pkg.name))
          throw new Error('CONSUMER_LINKS_LAYOUT: ' + pkg.name);
        await comparePackage(pkg.packageRoot, actual, true);
      }
      verified = true;
    },
    async save() {
      if (!verified) throw new Error('CONSUMER_LINKS_UNVERIFIED');
      await transfer(store, cache);
    },
  };
}
