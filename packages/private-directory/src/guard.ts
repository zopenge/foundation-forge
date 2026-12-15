import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, parse, resolve, sep } from 'node:path';
import type { BigIntStats } from 'node:fs';
import { validatePortableFilePath } from '@openge/forge-path-safety';
import { resolvePathWithinRoot } from '@openge/forge-path-safety/node';
import type { PrivateDirectory, PrivateDirectoryOptions } from './contracts.js';
import { failure, PrivateDirectoryError } from './errors.js';

export interface Access {
  checkRoot(path: string): void;
  create(path: string): Promise<boolean>;
  check(path: string, info: BigIntStats): void;
}

function active(signal?: AbortSignal) {
  if (signal === undefined) return;
  if (!(signal instanceof AbortSignal)) throw new PrivateDirectoryError('INVALID_OPTIONS');
  if (signal.aborted) throw new PrivateDirectoryError('OPERATION_ABORTED');
}

function leaf(name: string): string {
  if (validatePortableFilePath(name).includes('/')) throw new PrivateDirectoryError('INVALID_OPTIONS');
  return name;
}

function prepare({ rootDirectory, name, files = [], signal }: PrivateDirectoryOptions) {
  if (!isAbsolute(rootDirectory) || rootDirectory.includes('\0') || !Array.isArray(files) || files.length > 4096) {
    throw new PrivateDirectoryError('INVALID_OPTIONS');
  }
  const root = resolve(rootDirectory);
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/iu.test(rootDirectory)) {
    throw new PrivateDirectoryError('INVALID_OPTIONS');
  }
  const path = resolvePathWithinRoot(root, leaf(name));
  const children = Array.from(files, value => resolvePathWithinRoot(path, leaf(value)));
  const keys = process.platform === 'win32' ? children.map(file => file.toUpperCase()) : children;
  if (new Set(keys).size !== keys.length) throw new PrivateDirectoryError('INVALID_OPTIONS');
  active(signal);
  return { root, path, children, signal };
}

async function inspect(path: string, directory: boolean, signal?: AbortSignal) {
  active(signal);
  const info = await lstat(path, { bigint: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  });
  active(signal);
  if (info && (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n))) {
    throw new PrivateDirectoryError('INVALID_PATH');
  }
  return info;
}

function same(original: BigIntStats, found?: BigIntStats) {
  if (!found || original.dev !== found.dev || original.ino !== found.ino) throw new PrivateDirectoryError('IDENTITY_CHANGED');
  return found;
}

async function parent(root: string, signal?: AbortSignal) {
  const volume = parse(root).root;
  let cursor = volume;
  for (const part of root.slice(volume.length).split(sep)) {
    if (!await inspect(cursor, true, signal)) throw new PrivateDirectoryError('NOT_FOUND');
    cursor = resolve(cursor, part);
  }
  const info = await inspect(root, true, signal);
  if (!info) throw new PrivateDirectoryError('NOT_FOUND');
  if (await realpath(root) !== root) throw new PrivateDirectoryError('INVALID_PATH');
  return info;
}

export function directoryGuard(access: Access): PrivateDirectory {
  async function run(options: PrivateDirectoryOptions, create: boolean) {
    const { root, path, children, signal } = (() => {
      try { return prepare(options); }
      catch (error) {
        if (error instanceof PrivateDirectoryError) throw error;
        throw new PrivateDirectoryError('INVALID_OPTIONS');
      }
    })();
    try {
      const initialParent = await parent(root, signal);
      active(signal);
      access.checkRoot(root);
      let directory = await inspect(path, true, signal);
      let created = false;
      if (!directory && create) {
        created = await access.create(path);
        directory = await inspect(path, true, signal);
      }
      if (!directory) throw new PrivateDirectoryError('NOT_FOUND');
      const initial = directory;
      const originals = new Map<string, BigIntStats>();

      async function verify(currentSignal?: AbortSignal) {
        try {
          same(initialParent, await parent(root, currentSignal));
          const current = same(initial, await inspect(path, true, currentSignal));
          if (await realpath(path) !== path) throw new PrivateDirectoryError('INVALID_PATH');
          active(currentSignal);
          access.check(path, current);
          for (const child of children) {
            const file = await inspect(child, false, currentSignal);
            const original = originals.get(child);
            if (original) same(original, file);
            if (!file) continue;
            if (await realpath(child) !== child) throw new PrivateDirectoryError('INVALID_PATH');
            active(currentSignal);
            access.check(child, file);
            const checked = same(file, await inspect(child, false, currentSignal));
            if (!original) originals.set(child, checked);
          }
          same(initial, await inspect(path, true, currentSignal));
          same(initialParent, await inspect(root, true, currentSignal));
        } catch (error) { throw failure(error); }
      }

      await verify(signal);
      return Object.freeze({ path, created, verify });
    } catch (error) { throw failure(error); }
  }
  return { ensure: options => run(options, true), verify: options => run(options, false) };
}
