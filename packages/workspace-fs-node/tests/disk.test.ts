import * as filesystem from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { verifyWorkspaceFsConformance } from '../../workspace-fs/tests/provider-conformance.js';
import { createNodeWorkspace } from '../src/index.js';

vi.mock('node:fs/promises', async () => ({ ...await vi.importActual<typeof filesystem>('node:fs/promises') }));
const { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } = filesystem;
const temporary = fileURLToPath(new URL('../../../tmp/workspace-fs-node/', import.meta.url));
const fixtures: string[] = [];
const bytes = (text: string) => new TextEncoder().encode(text);
async function fixture() {
  await mkdir(temporary, { recursive: true });
  const base = await mkdtemp(join(temporary, 'disk-'));
  fixtures.push(base);
  const root = join(base, 'root'), outside = join(base, 'outside');
  await Promise.all([mkdir(root), mkdir(outside)]);
  return { root, outside, base };
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const base of fixtures.splice(0)) await rm(base, { recursive: true, force: true });
});

test('satisfies the shared asynchronous workspace contract on disk', async () => {
  const { root } = await fixture();
  await verifyWorkspaceFsConformance(createNodeWorkspace({ rootDirectory: root }));
});

test('persists files across independent workspaces and implements directory operations', async () => {
  const { root } = await fixture(), writer = createNodeWorkspace({ rootDirectory: root });
  await writer.init();
  await writer.promises.mkdir('/nested/child', { recursive: true });
  await writer.promises.writeFile('/nested/child/文.txt', bytes('磁盘'));
  expect(await readFile(join(root, 'nested/child/文.txt'), 'utf8')).toBe('磁盘');
  expect(await writer.promises.readdir('/nested')).toEqual(['child']);
  await writer.dispose();
  const reader = createNodeWorkspace({ rootDirectory: root });
  try {
    await reader.init();
    expect(await reader.promises.readFile('/nested/child/文.txt')).toEqual(bytes('磁盘'));
    expect((await reader.promises.stat('/nested/child')).isDirectory()).toBe(true);
    await expect(reader.promises.rm('/nested')).rejects.toMatchObject({ code: 'DIRECTORY_NOT_EMPTY' });
    await reader.promises.rm('/nested', { recursive: true });
    await reader.promises.mkdir('/empty');
    await reader.promises.rm('/empty');
    await reader.promises.rm('/missing', { force: true });
    expect(await readdir(root)).toEqual([]);
  } finally { await reader.dispose(); }
});

test('reports missing and incompatible entries using workspace error codes', async () => {
  const { root } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  try {
    await workspace.init();
    await expect(workspace.promises.readFile('/absent')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(workspace.promises.writeFile('/absent/file', bytes('x'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await workspace.promises.mkdir('/directory');
    await expect(workspace.promises.mkdir('/directory')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
    await expect(workspace.promises.readFile('/directory')).rejects.toMatchObject({ code: 'IS_DIRECTORY' });
    await expect(workspace.promises.writeFile('/directory', bytes('x'))).rejects.toMatchObject({ code: 'IS_DIRECTORY' });
    await workspace.promises.writeFile('/file', bytes('keep'));
    await expect(workspace.promises.readdir('/file')).rejects.toMatchObject({ code: 'NOT_DIRECTORY' });
    await expect(workspace.promises.stat('/file/child')).rejects.toMatchObject({ code: 'NOT_DIRECTORY' });
    expect((await readdir(root)).sort()).toEqual(['directory', 'file']);
  } finally { await workspace.dispose(); }
});

test('atomically replaces a hard-linked destination without modifying the other name', async () => {
  const { root, outside } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  try {
    await workspace.init();
    await writeFile(join(outside, 'original'), 'outside');
    await link(join(outside, 'original'), join(root, 'value'));
    await workspace.promises.writeFile('/value', bytes('inside'));
    expect(await readFile(join(root, 'value'), 'utf8')).toBe('inside');
    expect(await readFile(join(outside, 'original'), 'utf8')).toBe('outside');
    expect(await readdir(root)).toEqual(['value']);
  } finally { await workspace.dispose(); }
});

test('cleans up a partially written file after storage exhaustion and preserves the old value', async () => {
  const { root } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  await writeFile(join(root, 'value'), 'old');
  const open = filesystem.open;
  vi.spyOn(filesystem, 'open').mockImplementation(async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[1] === 'wx') {
      const write = handle.writeFile.bind(handle);
      vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
        await write(bytes('partial'));
        throw Object.assign(new Error('out of space'), { code: 'ENOSPC' });
      });
    }
    return handle;
  });
  try {
    await workspace.init();
    await expect(workspace.promises.writeFile('/value', bytes('new'))).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(await readFile(join(root, 'value'), 'utf8')).toBe('old');
    expect(await readdir(root)).toEqual(['value']);
  } finally { await workspace.dispose(); }
});

test('refuses a read handle that no longer matches the inspected file', async () => {
  const { root } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  await writeFile(join(root, 'value'), 'expected');
  await writeFile(join(root, 'other'), 'different');
  const open = filesystem.open;
  vi.spyOn(filesystem, 'open').mockImplementation(async (name, ...args) =>
    open(name === join(root, 'value') ? join(root, 'other') : name, ...args));
  try {
    await workspace.init();
    await expect(workspace.promises.readFile('/value')).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  } finally { await workspace.dispose(); }
});

test('rejects a directory replaced during enumeration before returning its names', async () => {
  const { root, outside } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  const listed = join(root, 'listed');
  await mkdir(listed);
  await writeFile(join(outside, 'other'), 'outside');
  vi.spyOn(filesystem, 'readdir').mockImplementationOnce(async (...args: Parameters<typeof readdir>) => {
    await rename(listed, join(root, 'previous'));
    await symlink(outside, listed, 'junction');
    return readdir(...args);
  });
  try {
    await workspace.init();
    await expect(workspace.promises.readdir('/listed')).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  } finally { await workspace.dispose(); }
});

test('rejects linked entries in reads, writes, directory creation, listing and recursive removal', async () => {
  const { root, outside } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  try {
    await workspace.init();
    await mkdir(join(root, 'tree'));
    await writeFile(join(root, 'tree/keep'), 'keep');
    await writeFile(join(outside, 'other'), 'outside');
    await symlink(outside, join(root, 'tree/alias'), 'junction');
    await expect(workspace.promises.rm('/tree')).rejects.toMatchObject({ code: 'DIRECTORY_NOT_EMPTY' });
    for (const action of [
      () => workspace.promises.readFile('/tree/alias/other'),
      () => workspace.promises.writeFile('/tree/alias/other', bytes('changed')),
      () => workspace.promises.mkdir('/tree/alias/new/nested', { recursive: true }),
      () => workspace.promises.stat('/tree/alias'),
      () => workspace.promises.readdir('/tree'),
      () => workspace.promises.rm('/tree/alias', { recursive: true, force: true }),
      () => workspace.promises.rm('/tree', { recursive: true }),
    ]) {
      await expect(action()).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
    }
    expect((await readdir(join(root, 'tree'))).sort()).toEqual(['alias', 'keep']);
    expect(await readdir(outside)).toEqual(['other']);
    expect(await readFile(join(outside, 'other'), 'utf8')).toBe('outside');
  } finally { await workspace.dispose(); }
});

test('requires an absolute, existing directory and does not create a missing root', async () => {
  const { base } = await fixture();
  expect(() => createNodeWorkspace({ rootDirectory: 'relative' })).toThrowError(expect.objectContaining({ code: 'INVALID_OPTIONS' }));
  const missing = createNodeWorkspace({ rootDirectory: join(base, 'missing') });
  await expect(missing.init()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(readdir(join(base, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(join(base, 'file'), 'keep');
  const fileRoot = createNodeWorkspace({ rootDirectory: join(base, 'file') });
  await expect(fileRoot.init()).rejects.toMatchObject({ code: 'NOT_DIRECTORY' });
});

test('checks the existing root and notices a replacement after initialization', async () => {
  const { root, base, outside } = await fixture(), workspace = createNodeWorkspace({ rootDirectory: root });
  try {
    await workspace.init();
    await workspace.promises.readdir('/');
    await rename(root, join(base, 'previous'));
    await symlink(outside, root, 'junction');
    await expect(workspace.promises.writeFile('/escaped', bytes('no'))).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
    const linked = createNodeWorkspace({ rootDirectory: root });
    await expect(linked.init()).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
    expect(await readdir(outside)).toEqual([]);
  } finally { await workspace.dispose(); }
});
