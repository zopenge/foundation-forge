import { writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { freezeManagedSource, inspectCommitTree } from '../src/node/source.js';
import { git, managedFixture } from './helpers/managed-fixture.js';

const fixtures: Awaited<ReturnType<typeof managedFixture>>[] = [];
afterEach(async () => { for (const f of fixtures.splice(0)) await f.dispose(); });
const fixture = async () => { const f = await managedFixture(); fixtures.push(f); return f; };

it('reads a complete tree larger than the command capture bound, with UTF-8 paths', async () => {
  const f = await fixture();
  for (let i = 0; i < 140; i++) await writeFile(resolve(f.cwd, `目录-file-${String(i).padStart(4, '0')}.txt`), 'data');
  git(f.cwd, 'add', '.'); git(f.cwd, 'commit', '-m', 'large tree');
  const source = await freezeManagedSource(f.cwd, 'release.config.json', f.execution);
  await expect(inspectCommitTree(source, f.execution)).resolves.toBeUndefined();
});
it('rejects LFS pointer content instead of accepting an incomplete checkout', async () => {
  const f = await fixture();
  await writeFile(resolve(f.cwd, 'source.txt'), `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 100\n`); f.commit();
  const source = await freezeManagedSource(f.cwd, 'release.config.json', f.execution);
  await expect(inspectCommitTree(source, f.execution)).rejects.toMatchObject({ code: 'SOURCE_UNSUPPORTED' });
});
it.each(['120000', '160000', 'newline'])('rejects unsupported committed tree entry %s', async mode => {
  const f = await fixture(); const source = await freezeManagedSource(f.cwd, 'release.config.json', f.execution);
  const oid = mode === '160000' ? f.sha : git(f.cwd, 'rev-parse', 'HEAD:source.txt');
  const tree = spawnSync('git', ['hash-object', '-t', 'tree', '--stdin', '--literally', '-w'], { cwd: f.cwd, shell: false, windowsHide: true,
    input: Buffer.concat([Buffer.from(`${mode === 'newline' ? '100644' : mode} ${mode === 'newline' ? 'bad\nname' : 'unsupported'}\0`), Buffer.from(oid, 'hex')]), encoding: 'utf8' });
  expect(tree.status, tree.stderr).toBe(0);
  const sha = git(f.cwd, 'commit-tree', tree.stdout.trim(), '-p', f.sha, '-m', 'synthetic tree');
  if (mode === 'newline' && process.platform !== 'win32') await expect(inspectCommitTree({ ...source, sha }, f.execution)).resolves.toBeUndefined();
  else await expect(inspectCommitTree({ ...source, sha }, f.execution)).rejects.toMatchObject({ code: 'SOURCE_UNSUPPORTED' });
});
