import { devNull } from 'node:os';
import { resolve } from 'node:path';

import {
  repositoryFilesErrorCodes,
  type RepositoryCommitAncestryOptions,
  type RepositoryTreeChange,
  type RepositoryTreeDiffOptions,
} from './contracts.js';
import { RepositoryFilesError } from './errors.js';
import { maxGitOutputBytes, runBoundedGitCommand } from './git-process.js';
import { parseTreeDiff } from './tree-diff.js';

const repositoryOverrides = new Set([
  'GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SHALLOW_FILE', 'GIT_NAMESPACE',
]);

// Git 打开空设备也可能发出 graft 弃用提示。只关闭这条提示，保留真实诊断和每条流的字节上限。
const runTreeQuery = (args: readonly string[], options: Parameters<typeof runBoundedGitCommand>[1]) =>
  runBoundedGitCommand(['-c', 'advice.graftFileDeprecated=false', ...args], options);

const queryOptions = ({ cwd, signal }: RepositoryTreeDiffOptions | RepositoryCommitAncestryOptions) => ({
  cwd: resolve(cwd ?? process.cwd()),
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !repositoryOverrides.has(key.toUpperCase()))),
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_GRAFT_FILE: devNull,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    // 旧版 Git 不认识 GIT_NO_LAZY_FETCH，也不允许它通过其他传输协议取回缺失对象。
    GIT_ALLOW_PROTOCOL: '',
  },
  maxOutputBytes: maxGitOutputBytes,
  strictUtf8: true,
  ...(signal === undefined ? {} : { signal }),
});

const objectId = (id: string): string => {
  if (typeof id !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(id)) {
    throw new RepositoryFilesError(repositoryFilesErrorCodes.invalidGitObject, { reason: 'FULL_ID_REQUIRED' });
  }
  return id.toLowerCase();
};

const checkObjects = async (
  options: ReturnType<typeof queryOptions>,
  base: string,
  target: string,
  targetType: 'commit' | 'tree',
): Promise<void> => {
  if (targetType !== 'commit' && targetType !== 'tree') {
    throw new RepositoryFilesError(repositoryFilesErrorCodes.invalidGitObject, { reason: 'INVALID_TYPE' });
  }
  const { stdout } = await runTreeQuery(['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    ...options,
    input: `${base}\n${target}\n`,
  });
  // 同时核对 Git 返回的完整 ID，拒绝把 SHA-256 仓库的 40 位前缀当作固定对象。
  if (stdout !== `${base} commit\n${target} ${targetType}\n`) {
    throw new RepositoryFilesError(repositoryFilesErrorCodes.invalidGitObject, { base, target, targetType });
  }
};

export const diffRepositoryTrees = async (
  options: RepositoryTreeDiffOptions,
): Promise<readonly RepositoryTreeChange[]> => {
  const query = queryOptions(options);
  const base = objectId(options.baseCommit);
  const target = objectId(options.target?.id);
  const maxOutputBytes = options.maxOutputBytes ?? maxGitOutputBytes;
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > maxGitOutputBytes) {
    throw new RepositoryFilesError(repositoryFilesErrorCodes.invalidOutputLimit, { maxOutputBytes });
  }
  await checkObjects(query, base, target, options.target.type);
  const { stdout } = await runTreeQuery([
    'diff-tree', '-r', '--no-commit-id', '--raw', '--no-abbrev', '-z', '--no-renames',
    '--no-relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', base, target, '--',
  ], { ...query, maxOutputBytes });
  return parseTreeDiff(stdout, base.length);
};

export const isRepositoryCommitAncestor = async (
  options: RepositoryCommitAncestryOptions,
): Promise<boolean> => {
  const query = queryOptions(options);
  const ancestor = objectId(options.ancestorCommit);
  const descendant = objectId(options.descendantCommit);
  await checkObjects(query, ancestor, descendant, 'commit');
  const result = await runTreeQuery(['merge-base', '--is-ancestor', ancestor, descendant], {
    ...query,
    allowedExitCodes: new Set([1]),
  });
  if (result.exitCode === 0) return true;
  // 浅仓库中找不到路径不代表完整历史中也不存在祖先关系。
  const { stdout } = await runTreeQuery(['rev-parse', '--is-shallow-repository'], query);
  if (result.hasStderr || stdout !== 'false\n') {
    throw new RepositoryFilesError(repositoryFilesErrorCodes.ancestryUnknown, { ancestor, descendant });
  }
  return false;
};
