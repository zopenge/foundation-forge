import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { openConsumerLinks } from '../../packages/consumer-links.mjs';

const fixture = async t => {
  const base = resolve(import.meta.dirname, '../../../tmp/tests');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(resolve(base, 'consumer-links-'));
  t.after(async () => {
    if ((await lstat(root)).isDirectory()) await rm(root, { recursive: true, force: true });
  });
  const directory = resolve(root, 'tmp/verification'), consumer = resolve(directory, 'consumer');
  const packages = [{ name: '@local/example', packageRoot: resolve(directory, 'unpacked') }];
  const open = () => openConsumerLinks({ repositoryRoot: root, consumerRoot: consumer, packages });
  const packagePath = resolve(consumer, 'node_modules/@local/example');
  const install = async (store, group = '@local') => {
    const folder = resolve(store, group, 'example/1/hash/node_modules/@local/example');
    for (const path of [folder, packages[0].packageRoot]) {
      await mkdir(path, { recursive: true });
      await writeFile(resolve(path, 'package.json'), 'v1');
    }
    await mkdir(resolve(packagePath, '..'), { recursive: true });
    await symlink(folder, packagePath, 'junction');
    return folder;
  };
  return { consumer, open, install, directory };
};

test('新建的消费者只复用第三方依赖，工作区包与新 tarball 逐文件核对', async t => {
  const { consumer, open, install, directory } = await fixture(t);
  const first = await open(), installed = await install(first.store);
  await mkdir(resolve(first.store, '@vendor'));
  await writeFile(resolve(first.store, '@vendor/index'), 'dep');
  await mkdir(resolve(installed, 'node_modules/.bin'), { recursive: true });
  await writeFile(resolve(installed, 'node_modules/.bin/tool'), 'bin');
  assert.equal(first.store, resolve(consumer, 'links'));
  await first.verify();
  await first.save();
  assert.equal(await readFile(resolve(installed, 'package.json'), 'utf8'), 'v1');
  await rm(directory, { recursive: true });
  const second = await open();
  assert.equal(await readFile(resolve(second.store, '@vendor/index'), 'utf8'), 'dep');
  await assert.rejects(lstat(resolve(second.store, '@local')), { code: 'ENOENT' });
  const next = await install(second.store);
  await writeFile(resolve(next, 'stale.js'), 'stale');
  await assert.rejects(second.verify(consumer), /CONSUMER_PACKAGE_DIFFERENT/u);
  await rm(resolve(next, 'stale.js'));
  await writeFile(resolve(next, 'package.json'), 'v2');
  await assert.rejects(second.verify(consumer), /CONSUMER_PACKAGE_DIFFERENT/u);
  await assert.rejects(second.save(), /CONSUMER_LINKS_UNVERIFIED/u);
});

test('工作区包不得解析到可复用的第三方目录', async t => {
  const { open, install } = await fixture(t);
  const links = await open();
  await install(links.store, '@foreign');
  await assert.rejects(links.verify(), /CONSUMER_LINKS_LAYOUT/u);
});
