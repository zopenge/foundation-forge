import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureTestTemporaryDirectory } from '../../shared/test-temporary-directory.mjs';
import { findConsumerBoundaryViolations, verifyConsumerBoundary } from '../../validation/verify-consumer-boundary.mjs';

const core = '@example/shared-parser';
const upper = '@example/cedar-app';
const declaredFiles = [
  ['package.json', JSON.stringify({ name: 'example-foundation', repository: {
    url: 'git+https://github.com/example/example-foundation.git',
  } })],
  ['packages/parser/package.json', JSON.stringify({ name: core, dependencies: { yaml: '2.9.0' } })],
];
const run = (...files) => findConsumerBoundaryViolations(
  new Map([...declaredFiles, ...files]),
  new Set([core]),
);

test('拦截公开说明中的接入记录标题和首个接入叙述', () => {
  const issues = run(['docs/parser.md', [
    '# 数据解析',
    '## 本次准入记录',
    '维护者批准以 Cedar App 为首个接入场景。',
    '## Integration history',
  ].join('\n')]);
  assert.deepEqual(issues.map(({ code, line }) => [code, line]), [
    ['CONSUMER_HISTORY', 2], ['CONSUMER_HISTORY', 3], ['CONSUMER_HISTORY', 4],
  ]);
});

test('拦截普通中英文段落中的具名调用方', () => {
  const issues = run(['docs/parser.md', [
    '# 数据解析',
    '该接口由 CedarConsole 调用。',
    'This entry is called by Maple Portal.',
    'MaplePortal uses this entry in production.',
    '调用方通过 HTTP 使用该入口。Example Foundation uses this syntax.',
  ].join('\n')]);
  assert.deepEqual(issues.map(({ code, line }) => [code, line]), [
    ['NAMED_CONSUMER', 2], ['NAMED_CONSUMER', 3], ['NAMED_CONSUMER', 4],
  ]);
});

test('区分仓库包路径、普通中立示例路径与未登记的具名包路径', () => {
  const samplePath = 'packages/' + 'cedar-app-core' + '/src/worker';
  const issues = run(
    ['packages/parser/tests/path.test.ts', JSON.stringify(samplePath)],
    ['docs/parser.md', 'Use ' + samplePath + '. Try packages/example-queue/src/index.ts or packages/parser/src/parser.ts.'],
    ['packages/parser/tests/other-paths.test.ts',
      "['packages/core/src/index.ts', 'packages/task-queue/src/worker', 'packages/frame-events/src']"],
  );
  assert.deepEqual(issues.map(({ code, reference }) => [code, reference]), [
    ['UNREGISTERED_PACKAGE_PATH', 'cedar-app-core'], ['UNREGISTERED_PACKAGE_PATH', 'cedar-app-core'],
  ]);
});

test('拦截本组织中指向其他仓库的坐标和跳出本工作区的固定版本包', () => {
  const issues = run(
    ['docs/parser.md', '[Caller](https://github.com/example/cedar-app) and [standard](https://github.com/opencontainers/distribution-spec).'],
    ['packages/parser/package.json', JSON.stringify({ name: core, dependencies: {
      [upper]: '1.0.0', yaml: '2.9.0',
    } })],
    ['.github/workflows/check.yml', 'jobs:\n  build:\n    uses: example/cedar-app/.github/workflows/build.yml@main'],
  );
  assert.deepEqual(issues.map(({ code }) => code), ['EXTERNAL_ORG_PACKAGE', 'EXTERNAL_ORG_REPOSITORY', 'EXTERNAL_ORG_REPOSITORY']);
});

test('拦截源码、声明和工具配置中的仓库外路径与未声明包', () => {
  const issues = run(
    ['packages/parser/src/index.ts', "import('../../../../cedar-app/source.js');\nexport * from 'yaml';"],
    ['packages/parser/src/contract.d.ts', `export type Input = import('${upper}/internal').Input;`],
    ['packages/parser/tsconfig.json', '{"compilerOptions":{"paths":{"#example":["../../../../cedar-app/*"]}}}'],
  );
  assert.deepEqual(issues.map(({ code }) => code), [
    'EXTERNAL_MODULE_PATH', 'UNDECLARED_MODULE', 'EXTERNAL_CONFIG_PATH',
  ]);
});

test('拦截指向邻仓的依赖、无对应工作区包的声明与 CI checkout', () => {
  const issues = run(
    ['packages/parser/package.json', JSON.stringify({
      name: core,
      dependencies: { 'cedar-fixture': 'file:../../../cedar-app', [upper]: 'workspace:*', yaml: '2.9.0' },
    })],
    ['.github/workflows/check.yml', [
      'jobs:',
      '  verify:',
      '    steps:',
      '      - uses: actions/checkout@v6',
      '        with:',
      '          repository: example/cedar-app',
    ].join('\n')],
  );
  assert.deepEqual(issues.map(({ code }) => code), [
    'NON_REGISTRY_DEPENDENCY', 'UNKNOWN_WORKSPACE_DEPENDENCY', 'EXTERNAL_CHECKOUT',
  ]);
});

test('允许中立包、标准术语、测试数据、通用基础设施和原版权声明', () => {
  const issues = run(
    ['docs/parser.md', '## 格式迁移\nEVM、RPC、Hub 和协议参考。'],
    ['packages/parser/NOTICE', 'Portions are MIT-licensed.\nCopyright (c) 2026 Example Authors.'],
    ['packages/parser/src/index.ts', "export * from 'yaml';\nexport * from './hub.js';"],
    ['packages/parser/tests/path.test.ts', "const virtualPath = '../../../sample';"],
    ['.github/workflows/check.yml', [
      'jobs:',
      '  verify:',
      '    steps:',
      '      - uses: actions/checkout@v6',
      '        with:',
      '          repository: example/example-foundation',
      '      - uses: actions/setup-node@v7',
    ].join('\n')],
  );
  assert.deepEqual(issues, []);
});

test('从私有目录读取真实文档并在改为中立内容后通过', async () => {
  const repository = fileURLToPath(new URL('../../../', import.meta.url));
  const tmp = await ensureTestTemporaryDirectory(repository, join(repository, 'tmp'));
  const root = await mkdtemp(join(tmp, 'bound-'));
  try {
    const path = 'README.md';
    await writeFile(join(root, path), '## 应用接入历史\nCedar App 使用该解析库。\n');
    const inspect = () => verifyConsumerBoundary(root, [path], new Set());
    assert.deepEqual((await inspect()).map(({ code, line }) => [code, line]), [['CONSUMER_HISTORY', 1]]);
    await writeFile(join(root, path), '## 格式约定\n调用方提供文本编码。\n');
    assert.deepEqual(await inspect(), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
