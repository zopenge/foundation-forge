import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { verifyDocumentationLinks } from '../../packages/package-consumer-runner.mjs';
import { ensureTestTemporaryDirectory } from '../../shared/test-temporary-directory.mjs';

const fixture = async t => {
  const repository = resolve(import.meta.dirname, '../../..');
  const base = await ensureTestTemporaryDirectory(repository, join(repository, 'tmp', 'tests'));
  const root = await mkdtemp(join(base, 'docs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    write: async (path, source) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    },
    check: packages => verifyDocumentationLinks(root, packages),
  };
};

test('跨页与页内中文锚点按标题匹配，跳过代码示例和外链', async t => {
  const { write, check } = await fixture(t);
  await write('guide.md', '# 使用 `API`\n## 选型\n## 选型\n[第二节](#选型-1)\n');
  await write('README.md', '[说明](guide.md#使用-api) [编码](guide.md#%E9%80%89%E5%9E%8B) [站外](https://example.org/#x)\n');
  await check();
  await write('README.md', '[失效](guide.md#不存在)\n');
  await assert.rejects(check(), /README\.md.*guide\.md#不存在/u);
  await write('README.md', '# 本页\n~~~md\n## 示例\n[错误](missing.md)\n~~~\n[跳转](#示例)\n');
  await assert.rejects(check(), /README\.md.*#示例/u);
  await write('README.md', '# 本页\n```md\n[错误](missing.md)\n```\n[跳转](#本页)\n');
  await check();
});

test('每个公开包须从中文首页经能力域直达唯一同目录名页面', async t => {
  const { write, check } = await fixture(t);
  const packages = [{ name: '@example/forge-parser', directory: 'packages/parser' }];
  await write('docs/README.md', '[格式](packages/formats/README.md)');
  await write('docs/packages/formats/README.md', '[专题](topic.md)');
  await write('docs/packages/formats/topic.md', '# @example/forge-parser');
  await assert.rejects(check(packages), /@example\/forge-parser.*parser\.md/u);
  await write('docs/packages/formats/parser.md', '# @example/forge-parser');
  await assert.rejects(check(packages), /formats\/README\.md.*parser\.md/u);
  await write('docs/packages/formats/README.md', '[解析](parser.md)');
  await check(packages);
  await write('docs/packages/formats/parser.md', '# @example/forge-parser-node');
  await assert.rejects(check(packages), /parser\.md.*@example\/forge-parser/u);
  await write('docs/packages/formats/parser.md', '# 解析\n\n安装 `@example/forge-parser`。');
  await write('docs/README.md', '[解析](packages/formats/parser.md)');
  await assert.rejects(check(packages), /docs\/README\.md.*formats\/README\.md/u);
  await write('docs/README.md', '[格式](packages/formats/README.md)');
  await write('docs/packages/another/parser.md', '# 重复');
  await assert.rejects(check(packages), /@example\/forge-parser.*parser\.md/u);
});

test('技能需要入口、匹配目录的名称和有效描述', async t => {
  const { write, check } = await fixture(t);
  const entry = '.agents/skills/example/SKILL.md';
  await write('.agents/skills/example/references/guide.md', '# 方法');
  await assert.rejects(check(), /example\/SKILL\.md/u);
  for (const header of ['', 'name: example', 'name: other\ndescription: 解析', 'name: example\ndescription: []',
    'name: example\ndescription: "   "', 'name: [']) {
    await write(entry, '---\n' + header + '\n---\n# 方法');
    await assert.rejects(check(), /example\/SKILL\.md/u);
  }
  await write(entry, '---\r\nname: example\r\ndescription: 解析\r\n---\r\n[指南](references/guide.md)');
  await check();
});

test('技能正文及参考资料拒绝具体临时路径和个人路径，维护手册仍可说明正式位置', async t => {
  const { write, check } = await fixture(t);
  const entry = '.agents/skills/example/SKILL.md';
  const ref = '.agents/skills/example/references/method.md';
  const header = '---\nname: example\ndescription: 诊断\n---\n';
  await write('docs/maintenance/guide.md', '工作区使用 `tmp/`。');
  await write(entry, header + '[指南](../../../docs/maintenance/guide.md)\n[参考](references/method.md)');
  await write(ref, '用 `scripts/check/check-runner.mjs` 验证，见 https://example.org/documentation');
  await check();
  for (const path of ['tmp/run', '../.tmp/run', 'tmp\\job', '/home/example/project', '/Users/example/test',
    'C:\\Users\\example\\file', 'E:/work/repo', '%TEMP%\\test']) {
    await write(ref, '位置 `' + path + '`');
    await assert.rejects(check(), /references\/method\.md:1/u, path);
  }
  await write(ref, '# 方法');
  await write(entry, header + '读取 tmp/check');
  await assert.rejects(check(), /example\/SKILL\.md:5/u);
});
