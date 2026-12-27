import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { diffRepositoryTrees, isRepositoryCommitAncestor } from '../src/index.js';
import { parseTreeDiff } from '../src/tree-diff.js';
import { withTestRepositories, type RepositoryFixture } from './fixtures.js';

const repositoryTest = (name: string, body: (fixture: RepositoryFixture) => Promise<void>) =>
  test(name, context => withTestRepositories(context, body), 15_000);

repositoryTest('preserves NUL-delimited paths, both modes and types, without guessing renames', async ({ createRoot, runGit, signal }) => {
  const cwd = await createRoot();
  const git = async (args: string[], input?: string) => (await runGit(cwd, args, input)).trim();
  const blob = await git(['hash-object', '-w', '--stdin'], 'target');
  const tree = (...entries: string[]) => git(['mktree', '-z'], entries.join('\0') + '\0');
  const original = await tree(
    `100644 blob ${blob}\told name`,
    `100644 blob ${blob}\tmode`,
    `100644 blob ${blob}\tlink`,
  );
  const baseCommit = await git(['commit-tree', original, '-m', 'base']);
  const unusual = '-选项\t换行\n\\tail ';
  const modified = await tree(
    `100644 blob ${blob}\t${unusual}`,
    `100755 blob ${blob}\tmode`,
    `120000 blob ${blob}\tlink`,
    `160000 commit ${baseCommit}\tmodule`,
  );
  const id = await git(['commit-tree', modified, '-p', baseCommit, '-m', 'next']);
  const file = { id: blob, mode: '100644', type: 'blob' };
  await git(['config', 'diff.renames', 'true']);
  await git(['config', 'diff.ignoreSubmodules', 'all']);
  await git(['replace', id, baseCommit]);
  await expect(diffRepositoryTrees({ cwd, baseCommit, target: { type: 'commit', id }, signal })).resolves.toEqual([
    { status: 'A', path: unusual, before: null, after: file },
    { status: 'T', path: 'link', before: file, after: { ...file, mode: '120000' } },
    { status: 'M', path: 'mode', before: file, after: { ...file, mode: '100755' } },
    { status: 'A', path: 'module', before: null, after: { id: baseCommit, mode: '160000', type: 'commit' } },
    { status: 'D', path: 'old name', before: file, after: null },
  ]);
});

repositoryTest('compares a written tree even after the index and worktree change', async ({ createRoot, runGit, signal }) => {
  const root = await createRoot();
  const git = async (...args: string[]) => (await runGit(root, args)).trim();
  await git('commit', '--quiet', '--allow-empty', '-m', 'base');
  const baseCommit = await git('rev-parse', 'HEAD');
  const cwd = join(root, 'nested');
  await mkdir(cwd);
  await writeFile(join(root, 'file'), 'saved');
  await git('add', 'file');
  const id = await git('write-tree');
  const saved = await git('rev-parse', ':file');
  await writeFile(join(root, 'file'), 'staged');
  await git('add', 'file');
  await writeFile(join(root, 'file'), 'uncommitted');
  await writeFile(join(root, baseCommit), 'ambiguous name');
  const index = await readFile(join(root, '.git', 'index'));
  const target = { type: 'tree', id } as const;
  const options = { cwd, baseCommit, target, signal };
  const expected = [{ path: 'file', status: 'A', before: null, after: { mode: '100644', type: 'blob', id: saved } }];
  const rawBytes = Buffer.byteLength(await runGit(root, ['diff-tree', '--raw', '-r', '-z', '--no-abbrev', baseCommit, id, '--']));
  await expect(diffRepositoryTrees({ ...options, maxOutputBytes: rawBytes })).resolves.toEqual(expected);
  await expect(diffRepositoryTrees({ ...options, maxOutputBytes: rawBytes - 1 })).rejects.toMatchObject({
    code: 'GIT_OUTPUT_LIMIT_EXCEEDED',
  });
  await expect(readFile(join(root, '.git', 'index'))).resolves.toEqual(index);
  await expect(readFile(join(root, 'file'), 'utf8')).resolves.toBe('uncommitted');
});

repositoryTest('distinguishes equal trees, unrelated commits, incomplete history and failed commands', async ({ createRoot, runGit, signal }) => {
  const cwd = await createRoot();
  const git = async (...args: string[]) => (await runGit(cwd, args)).trim();
  const tree = await git('write-tree');
  const parent = await git('commit-tree', tree, '-m', 'parent');
  const child = await git('commit-tree', tree, '-p', parent, '-m', 'child');
  const other = await git('commit-tree', tree, '-m', 'other');
  const options = { cwd, signal, ancestorCommit: parent, descendantCommit: child };
  await git('config', 'advice.graftFileDeprecated', 'true');
  await expect(diffRepositoryTrees({ cwd, signal, baseCommit: parent, target: { type: 'commit', id: child } })).resolves.toEqual([]);
  await expect(diffRepositoryTrees({
    cwd, signal, baseCommit: parent, target: { type: 'tree', id: tree }, maxOutputBytes: 1,
  })).resolves.toEqual([]);
  await expect(isRepositoryCommitAncestor(options)).resolves.toBe(true);
  await expect(isRepositoryCommitAncestor({ ...options, descendantCommit: parent })).resolves.toBe(true);
  await expect(isRepositoryCommitAncestor({ ...options, descendantCommit: other })).resolves.toBe(false);
  await mkdir(join(cwd, '.git', 'info'), { recursive: true });
  await writeFile(join(cwd, '.git', 'info', 'grafts'), `${other} ${parent}\n`);
  await expect(isRepositoryCommitAncestor({ ...options, descendantCommit: other })).resolves.toBe(false);
  await writeFile(join(cwd, '.git', 'info', 'grafts'), '');
  await writeFile(join(cwd, '.git', 'shallow'), child + '\n');
  await expect(isRepositoryCommitAncestor(options)).rejects.toMatchObject({ code: 'ANCESTRY_UNKNOWN' });
  await writeFile(join(cwd, '.git', 'shallow'), 'invalid\n');
  await expect(isRepositoryCommitAncestor(options)).rejects.toMatchObject({ code: 'GIT_COMMAND_FAILED' });
});

repositoryTest('rejects revisions, missing objects and incorrect object types before returning any verdict', async ({ createRoot, runGit, signal }) => {
  const cwd = await createRoot();
  const git = async (...args: string[]) => (await runGit(cwd, args)).trim();
  const tree = await git('write-tree');
  const baseCommit = await git('commit-tree', tree, '-m', 'root');
  const options = { cwd, signal, baseCommit, target: { type: 'tree', id: tree } } as const;
  for (const id of ['HEAD', '--all', ':(glob)**', baseCommit.slice(0, 10), baseCommit + '\n', 'f'.repeat(40), tree]) {
    await expect(diffRepositoryTrees({ ...options, baseCommit: id })).rejects.toMatchObject({ code: 'INVALID_GIT_OBJECT' });
  }
  await expect(diffRepositoryTrees({ ...options, target: { type: 'tree', id: baseCommit } }))
    .rejects.toMatchObject({ code: 'INVALID_GIT_OBJECT' });
  await expect(isRepositoryCommitAncestor({ cwd, signal, ancestorCommit: baseCommit, descendantCommit: tree }))
    .rejects.toMatchObject({ code: 'INVALID_GIT_OBJECT' });
  for (const maxOutputBytes of [0, 1.5, 16 * 1_024 * 1_024 + 1]) {
    await expect(diffRepositoryTrees({ ...options, maxOutputBytes })).rejects.toMatchObject({ code: 'INVALID_OUTPUT_LIMIT' });
  }
  await expect(diffRepositoryTrees({ ...options, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
  await expect(isRepositoryCommitAncestor({ cwd, signal: AbortSignal.abort(), ancestorCommit: baseCommit, descendantCommit: baseCommit }))
    .rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
});

repositoryTest('accepts complete SHA-256 object IDs but never accepts their SHA-1-sized prefixes', async ({ createRoot, runGit, signal }) => {
  const cwd = join(await createRoot(), 'sha256');
  await mkdir(cwd);
  const git = async (...args: string[]) => (await runGit(cwd, args)).trim();
  await git('init', '--quiet', '--object-format=sha256');
  const tree = await git('write-tree');
  const baseCommit = await git('commit-tree', tree, '-m', 'base');
  expect(baseCommit).toHaveLength(64);
  const options = { cwd, signal, baseCommit, target: { type: 'tree', id: tree } } as const;
  await expect(diffRepositoryTrees(options)).resolves.toEqual([]);
  await expect(diffRepositoryTrees({ ...options, baseCommit: baseCommit.slice(0, 40) }))
    .rejects.toMatchObject({ code: 'INVALID_GIT_OBJECT' });
});

repositoryTest('rejects an unrepresentable path instead of returning a lossy filename', async ({ createRoot, runGit, signal }) => {
  const cwd = await createRoot();
  const git = async (args: string[], input?: string) => (await runGit(cwd, args, input)).trim();
  const baseCommit = await git(['commit-tree', await git(['write-tree']), '-m', 'base']);
  const blob = await git(['hash-object', '-w', '--stdin'], 'file');
  const id = await git(['mktree'], `100644 blob ${blob}\t"broken\\377"\n`);
  await expect(diffRepositoryTrees({ cwd, signal, baseCommit, target: { type: 'tree', id } }))
    .rejects.toMatchObject({ code: 'INVALID_GIT_OUTPUT' });
});

test('rejects truncated, inconsistent and unexpected raw records instead of returning partial changes', () => {
  const header = `:000000 100644 ${'0'.repeat(40)} ${'a'.repeat(40)} A`;
  const valid = `${header}\0first\0`;
  for (const broken of [header, header + '\0second', header + '\0\0', header.replace(' A', ' D') + '\0second\0',
    header.replace(' A', ' R100') + '\0old\0new\0', header.replace('100644', '777777') + '\0bad\0']) {
    expect(() => parseTreeDiff(valid + broken, 40)).toThrow('INVALID_GIT_OUTPUT');
  }
});
