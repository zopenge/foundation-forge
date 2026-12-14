import type { BigIntStats } from 'node:fs';
import { lstat, opendir } from 'node:fs/promises';
import { parse, resolve, sep } from 'node:path';
import type { OperationBudget } from '../budget.js';
import { ArtifactPublicationError } from '../errors.js';
import type { ArtifactCaptureSource, ArtifactFileCaptureOptions } from './capture-contracts.js';
import { capturePath } from './capture-validation.js';

const directoryStamp = (info: BigIntStats): string =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.mode, info.nlink].join(':');

async function assertDirectory(target: string, budget: OperationBudget): Promise<void> {
  const volume = parse(target).root;
  let current = volume;
  for (const part of ['', ...target.slice(volume.length).split(sep).filter(Boolean)]) {
    if (part) current = resolve(current, part);
    budget.assertActive();
    const metadata = await lstat(current);
    budget.assertActive();
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw new ArtifactPublicationError('INVALID_SOURCE');
  }
}

export async function verifySourceClosure(source: ArtifactCaptureSource, visits: { count: number; readonly max: number },
  budget: OperationBudget, sensitivity: ArtifactFileCaptureOptions['pathCaseSensitivity']): Promise<void> {
  await assertDirectory(source.rootDirectory, budget);
  if (source.closure === 'declared') return;
  const expected = new Set(source.files.map(file => file.sourcePath)), seen = new Set<string>(), names = new Map<string, string>();
  const walk = async (directory: string, prefix: string): Promise<void> => {
    budget.assertActive();
    const before = directoryStamp(await lstat(directory, { bigint: true }));
    const handle = await opendir(directory, { bufferSize: 1 });
    let failed = false, failure: unknown;
    try {
      for (;;) {
        budget.assertActive();
        const entry = await handle.read();
        budget.assertActive();
        if (!entry) break;
        if (++visits.count > visits.max) throw new ArtifactPublicationError('BUDGET_EXCEEDED');
        const path = capturePath(prefix ? `${prefix}/${entry.name}` : entry.name), target = resolve(directory, entry.name);
        const key = sensitivity === 'case-insensitive' ? path.toLowerCase() : path;
        if (names.has(key) && names.get(key) !== path) throw new ArtifactPublicationError('INVALID_SOURCE');
        names.set(key, path);
        const info = await lstat(target);
        budget.assertActive();
        if (info.isSymbolicLink()) throw new ArtifactPublicationError('INVALID_SOURCE');
        if (info.isDirectory()) {
          await assertDirectory(target, budget);
          await walk(target, path);
        } else if (info.isFile() && expected.has(path)) seen.add(path);
        else throw new ArtifactPublicationError('INVALID_SOURCE');
      }
    } catch (error) { failed = true; failure = error; }
    finally {
      try { await handle.close(); }
      catch { budget.markUnconfirmedResource(); failed = true; failure = new ArtifactPublicationError('CLOSURE_UNCONFIRMED'); }
    }
    if (failed) throw failure;
    await assertDirectory(directory, budget);
    if (before !== directoryStamp(await lstat(directory, { bigint: true }))) throw new ArtifactPublicationError('INTEGRITY_MISMATCH');
  };
  await walk(source.rootDirectory, '');
  if (seen.size !== expected.size) throw new ArtifactPublicationError('INVALID_SOURCE');
  budget.assertActive();
}
