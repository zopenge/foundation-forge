import type { BigIntStats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { isAbsolute, parse, resolve, sep } from 'node:path';
import { validatePortableFilePath } from '@openge/forge-path-safety';
import { resolveExistingPathWithinRoot, resolvePathWithinRoot } from '@openge/forge-path-safety/node';
import type { FileSnapshotOptions } from './contracts.js';
import { FileSnapshotError, sourceFailure } from './errors.js';

/** 从卷根开始逐段检查，避免仅校验 realpath 而放行指向根内的链接。 */
export async function inspectPath(target: string, assertActive: () => void): Promise<BigIntStats> {
  const volume = parse(target).root;
  let current = volume;
  for (const part of target.slice(volume.length).split(sep)) {
    assertActive();
    const info = await lstat(current);
    assertActive();
    if (info.isSymbolicLink() || !info.isDirectory()) throw new FileSnapshotError('INVALID_SOURCE');
    current = resolve(current, part);
  }
  const info = await lstat(target, { bigint: true });
  assertActive();
  if (info.isSymbolicLink() || !info.isFile()) throw new FileSnapshotError('INVALID_SOURCE');
  return info;
}

export function assertIdentity(before: BigIntStats, current: BigIntStats): void {
  if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino
    || current.size !== before.size || current.mode !== before.mode || current.nlink !== before.nlink
    || current.mtimeNs !== before.mtimeNs || current.ctimeNs !== before.ctimeNs) {
    throw new FileSnapshotError('INTEGRITY_MISMATCH');
  }
}

export async function identifySource(rootDirectory: string, path: string, hardLinks: FileSnapshotOptions['hardLinks'],
  assertActive: () => void) {
  if (!isAbsolute(rootDirectory)) throw new FileSnapshotError('INVALID_SOURCE');
  if (process.platform === 'win32') validatePortableFilePath(path);
  const target = resolvePathWithinRoot(rootDirectory, path);
  const before = await inspectPath(target, assertActive);
  if (hardLinks === 'reject' && before.nlink !== 1n) throw new FileSnapshotError('INVALID_SOURCE');
  const canonicalPath = await resolveExistingPathWithinRoot(rootDirectory, path);
  assertActive();
  const verify = async () => {
    try {
      assertIdentity(before, await inspectPath(target, assertActive));
      if (await resolveExistingPathWithinRoot(rootDirectory, path) !== canonicalPath) {
        throw new FileSnapshotError('INTEGRITY_MISMATCH');
      }
      assertActive();
      assertIdentity(before, await lstat(target, { bigint: true }));
      assertActive();
    } catch (error) { throw sourceFailure(error); }
  };
  return { target, before, canonicalPath, verify };
}
