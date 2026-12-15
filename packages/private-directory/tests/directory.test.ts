import { execFile } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createLinuxPrivateDirectory, createWindowsNtfsPrivateDirectory,
  PrivateDirectoryError, type PrivateDirectory,
} from '../src/index.js';

const windows = process.platform === 'win32';
const temporary = resolve(import.meta.dirname, '../../../tmp');
let rootDirectory: string;
let guard: PrivateDirectory;
const options = () => ({ rootDirectory, name: 'd', files: ['entry'] });

beforeEach(async () => {
  await mkdir(temporary, { recursive: true });
  rootDirectory = await mkdtemp(join(temporary, 'pd-'));
  guard = await (windows ? createWindowsNtfsPrivateDirectory() : createLinuxPrivateDirectory());
});
afterEach(async () => { await rm(rootDirectory, { recursive: true, force: true }); });

async function grantRead(path: string) {
  if (windows) {
    const acl = join(process.env.SystemRoot ?? '', 'System32', 'icacls.exe');
    const execute = (...args: string[]) => promisify(execFile)(acl, [path, ...args], { windowsHide: true });
    await execute('/grant', '*S-1-1-0:(RX)');
    return async () => (await execute()).stdout;
  }
  await chmod(path, 0o755);
  return async () => String((await stat(path)).mode);
}

it('creates only one private leaf, supports inherited files and checks without writing', async () => {
  await expect(guard.verify(options())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(await readdir(rootDirectory)).toEqual([]);
  const parent = await stat(rootDirectory);
  const snapshot = await guard.ensure(options());
  expect(snapshot.created).toBe(true);
  expect(snapshot.path).toBe(join(rootDirectory, 'd'));
  expect(await stat(rootDirectory)).toMatchObject({ ino: parent.ino, mode: parent.mode });
  await writeFile(join(snapshot.path, 'entry'), 'data', { mode: 0o600 });
  await snapshot.verify();
  expect((await guard.ensure(options())).created).toBe(false);
  const verified = await guard.verify(options());
  expect(verified.created).toBe(false);
  if (!windows) expect((await stat(snapshot.path)).mode & 0o777).toBe(0o700);
  await verified.verify();
});

it('never repairs permissions on a shared directory or file', async () => {
  const snapshot = await guard.ensure(options());
  const file = join(snapshot.path, 'entry');
  await writeFile(file, 'unchanged', { mode: 0o600 });
  for (const path of [file, snapshot.path]) {
    const observe = await grantRead(path);
    const original = await observe();
    const input = { ...options(), files: path === file ? ['entry'] : [] };
    await expect(guard.ensure(input)).rejects.toMatchObject({ code: 'NOT_PRIVATE' });
    await expect(guard.verify(input)).rejects.toMatchObject({ code: 'NOT_PRIVATE' });
    await expect(snapshot.verify()).rejects.toMatchObject({ code: 'NOT_PRIVATE' });
    expect(await observe()).toBe(original);
    expect(await readFile(file, 'utf8')).toBe('unchanged');
  }
});

it('keeps the original options, detects replacement of a directory and a file', async () => {
  const input = options();
  const initial = await guard.ensure(input);
  const file = join(initial.path, 'entry');
  await writeFile(file, 'one', { mode: 0o600 });
  const checking = guard.verify(input);
  input.files.length = 0;
  input.name = 'other';
  const snapshot = await checking;
  await rename(file, file + '-old');
  await writeFile(file, 'two', { mode: 0o600 });
  await expect(snapshot.verify()).rejects.toMatchObject({ code: 'IDENTITY_CHANGED' });
  await rename(initial.path, initial.path + '-old');
  await guard.ensure(options());
  await expect(initial.verify()).rejects.toMatchObject({ code: 'IDENTITY_CHANGED' });
});

it('rejects hard-linked files, non-files, linked roots and linked directories', async () => {
  const dir = (await guard.ensure(options())).path;
  const file = join(dir, 'entry');
  const other = join(dir, 'other');
  await writeFile(other, '', { mode: 0o600 });
  await link(other, file);
  await expect(guard.verify(options())).rejects.toMatchObject({ code: 'INVALID_PATH' });
  await rm(file);
  await mkdir(file);
  await expect(guard.verify(options())).rejects.toMatchObject({ code: 'INVALID_PATH' });
  const alias = join(rootDirectory, 'alias');
  await symlink(dir, alias, windows ? 'junction' : 'dir');
  await expect(guard.ensure({ ...options(), name: 'alias' })).rejects.toMatchObject({ code: 'INVALID_PATH' });
  await expect(guard.ensure({ ...options(), rootDirectory: alias })).rejects.toMatchObject({ code: 'INVALID_PATH' });
  expect(await readdir(dir)).not.toContain('d');
});

it('does not create or repair after cancellation and omits caller data in errors', async () => {
  const signal = AbortSignal.abort('sensitive');
  const failure: unknown = await guard.ensure({ ...options(), signal }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(PrivateDirectoryError);
  expect(failure).toMatchObject({ code: 'OPERATION_ABORTED' });
  expect(JSON.stringify(failure)).not.toContain('sensitive');
  expect(await readdir(rootDirectory)).toEqual([]);
  await expect((await guard.ensure(options())).verify(signal)).rejects.toMatchObject({ code: 'OPERATION_ABORTED' });
});

it('rejects unsuitable inputs before any action', async () => {
  for (const invalid of [
    { rootDirectory: 'relative' }, { name: 'a/b' }, { name: '../other' }, { name: 'NUL' },
    { name: 'a:other' }, { name: '.' }, { files: ['a/', 'a'] }, { files: ['..'] }, { files: ['x', 'x'] },
  ]) await expect(guard.ensure({ ...options(), ...invalid })).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  expect(await readdir(rootDirectory)).toEqual([]);
  const wrongPlatform = windows ? createLinuxPrivateDirectory : createWindowsNtfsPrivateDirectory;
  await expect(wrongPlatform()).rejects.toMatchObject({ code: 'UNSUPPORTED_PLATFORM' });
});

it('only reports a single creator when calls compete for one private leaf', async () => {
  const snapshots = await Promise.all([guard.ensure(options()), guard.ensure(options())]);
  expect(snapshots.filter(result => result.created)).toHaveLength(1);
  await Promise.all(snapshots.map(result => result.verify()));
});
