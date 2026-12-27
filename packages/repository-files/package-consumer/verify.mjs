import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';

import {
  diffRepositoryTrees,
  isRepositoryCommitAncestor,
  listRepositoryFiles,
} from '@openge/forge-repository-files';

assert.ok(process.env.PACKAGE_CONSUMER_TYPESCRIPT);
assert.ok(process.env.PACKAGE_CONSUMER_ROOT);
const fixture = import.meta.dirname;
assert.equal(await realpath(dirname(fixture)), await realpath(join(process.env.PACKAGE_CONSUMER_ROOT, 'smoke')));
execFileSync(process.execPath, [process.env.PACKAGE_CONSUMER_TYPESCRIPT, '-p', join(fixture, 'tsconfig.json'),
  '--pretty', 'false'], { windowsHide: true, stdio: 'inherit' });

const cwd = await mkdtemp(join(fixture, 'git-'));
const owned = await lstat(cwd, { bigint: true });
try {
  const home = join(cwd, '.git', 'fixture-home');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)));
  const git = (...args) => execFileSync('git', ['-c', 'init.templateDir=', '-c', `core.hooksPath=${home}`,
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd, windowsHide: true, encoding: 'utf8',
    env: { ...env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '',
      GIT_CEILING_DIRECTORIES: dirname(cwd) },
  }).trim();
  git('init', '--quiet');
  await writeFile(join(cwd, 'fixture.ts'), 'export {};\n');
  git('add', 'fixture.ts');
  assert.ok((await listRepositoryFiles({ cwd })).includes('fixture.ts'));
  assert.deepEqual(await listRepositoryFiles({ cwd, pathFormat: 'git' }), ['fixture.ts']);
  const blob = git('rev-parse', ':fixture.ts');
  const baseCommit = git('commit-tree', git('write-tree'), '-m', 'base');
  git('rm', '--cached', 'fixture.ts');
  const tree = git('write-tree');
  const next = git('commit-tree', tree, '-p', baseCommit, '-m', 'next');
  git('add', 'fixture.ts');
  for (const target of [{ type: 'tree', id: tree }, { type: 'commit', id: next }]) {
    assert.deepEqual(await diffRepositoryTrees({ cwd, baseCommit, target }), [
      { status: 'D', path: 'fixture.ts', before: { mode: '100644', type: 'blob', id: blob }, after: null },
    ]);
  }
  assert.equal(await isRepositoryCommitAncestor({ cwd, ancestorCommit: baseCommit, descendantCommit: next }), true);
  assert.equal(await isRepositoryCommitAncestor({ cwd, ancestorCommit: next, descendantCommit: baseCommit }), false);
  await assert.rejects(isRepositoryCommitAncestor({ cwd, ancestorCommit: baseCommit, descendantCommit: tree }),
    { code: 'INVALID_GIT_OBJECT' });
} finally {
  const current = await lstat(cwd, { bigint: true });
  assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.ino === owned.ino && current.dev === owned.dev);
  await rm(cwd, { recursive: true });
  await assert.rejects(lstat(cwd), { code: 'ENOENT' });
}
