import { expect, test } from 'vitest';
import { normalizeWorkspacePath } from '../src/index.js';
import { createMemoryWorkspace } from '../src/memory.js';
import { verifyWorkspaceFsConformance } from './provider-conformance.js';

test('runs the common provider conformance against the explicit memory entry', () => verifyWorkspaceFsConformance(createMemoryWorkspace()));

test('uses a portable virtual root and rejects ambiguous path syntax', () => {
  for (const input of ['dir/a', '/dir/a']) expect(normalizeWorkspacePath(input)).toBe('/dir/a');
  expect(normalizeWorkspacePath('/')).toBe('/');
  for (const path of ['', '//', '/a/', './b', 'a/..', 'a//b', 'a\\b', 'C:/x', 'LPT1.txt', 'a:x', 'z.', '\u0000x']) {
    expect(() => normalizeWorkspacePath(path)).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }));
  }
});

test('all six operations share path, type, ordering, UTF-8 and quota semantics', async () => {
  const fs = createMemoryWorkspace({ maxBytes: 6, maxFileBytes: 5 });
  await fs.init();
  const io = fs.promises;
  expect(fs.capabilities).toEqual({ synchronous: false, persistence: 'memory', quotaBytes: 6, maxFileBytes: 5 });
  await io.mkdir('/dir/sub', { recursive: true });
  await io.writeFile('dir/b', '中', 'utf8');
  const input = Uint8Array.of(1, 2);
  const written = io.writeFile('/dir/a', input);
  input.fill(0); await written;
  expect(await io.readFile('dir/b', 'utf-8')).toBe('中');
  const read = await io.readFile('dir/a'); read.fill(0);
  expect(await io.readFile('dir/a')).toEqual(Uint8Array.of(1, 2));
  expect(await io.readdir('dir')).toEqual(['a', 'b', 'sub']);
  expect((await io.readdir('dir', { withFileTypes: true })).map(e => [e.name, e.isDirectory()])).toEqual([['a', false], ['b', false], ['sub', true]]);
  expect((await io.stat('dir/a')).isFile()).toBe(true);
  await expect(io.writeFile('dir/a', '1234')).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
  await expect(io.writeFile('dir/a', '123456')).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  await expect(io.rm('/dir')).rejects.toMatchObject({ code: 'DIRECTORY_NOT_EMPTY' });
  await expect(io.rm('/', { recursive: true, force: true })).rejects.toMatchObject({ code: 'INVALID_PATH' });
  await io.rm('/dir/sub');
  await io.rm('/dir', { recursive: true });
  await io.rm('/missing', { force: true });
  expect(await io.readdir('/')).toEqual([]);
  await io.writeFile('empty', '');
  await fs.dispose(); await fs.init();
  await expect(fs.promises.stat('/empty')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await fs.dispose();
});

test('preserves a leading UTF-8 BOM and reports an optional memory workspace label', async () => {
  const fs = createMemoryWorkspace({ label: 'preview' });
  await fs.init();
  await fs.promises.writeFile('/document', '\ufeff内容');
  expect(await fs.promises.readFile('/document', 'utf8')).toBe('\ufeff内容');
  expect(fs.capabilities.label).toBe('preview');
  await fs.dispose();
});

test('rejects other typed views and detached bytes through the public file contract', async () => {
  const fs = createMemoryWorkspace();
  await fs.init();
  const write = (value: unknown) => Reflect.apply(fs.promises.writeFile, fs.promises, ['file', value]);
  const detached = new Uint8Array(3);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  for (const value of [new DataView(new ArrayBuffer(1)), new Uint16Array(2), detached]) {
    await expect(write(value)).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  }
  await fs.dispose();
});
