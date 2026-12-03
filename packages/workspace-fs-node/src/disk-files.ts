import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { WorkspaceError } from '@openge/forge-workspace-fs';
import { type DiskScope, requireEntry, sameEntry, systemCode } from './disk-paths.js';

export async function readDiskFile(scope: DiskScope, path: string): Promise<Uint8Array> {
  const entry = await scope.inspect(path), expected = requireEntry(entry);
  if (expected.isDirectory()) throw new WorkspaceError('IS_DIRECTORY');
  const handle = await open(entry.filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    const current = requireEntry(await scope.inspect(path));
    if (!opened.isFile() || !sameEntry(expected, opened) || !sameEntry(opened, current)) throw new WorkspaceError('UNSAFE_PATH');
    return new Uint8Array(await handle.readFile());
  } finally { await handle.close(); }
}

export async function writeDiskFile(scope: DiskScope, path: string, bytes: Uint8Array): Promise<void> {
  const target = await scope.inspect(path);
  if (target.stats?.isDirectory()) throw new WorkspaceError('IS_DIRECTORY');
  const temporaryPath = path.slice(0, path.lastIndexOf('/') + 1) + 'forge-workspace-' + randomUUID() + '.tmp';
  const temporary = await scope.inspect(temporaryPath);
  const handle = await open(temporary.filename, 'wx', 0o600);
  let identity: BigIntStats | undefined;
  try {
    try {
      identity = await handle.stat({ bigint: true });
      await handle.writeFile(bytes);
    } finally { await handle.close(); }
    const destination = await scope.inspect(path);
    if (destination.stats?.isDirectory()) throw new WorkspaceError('IS_DIRECTORY');
    const source = requireEntry(await scope.inspect(temporaryPath));
    if (!source.isFile() || !sameEntry(identity, source)) throw new WorkspaceError('UNSAFE_PATH');
    await rename(temporary.filename, destination.filename);
  } catch (cause) {
    if (identity) {
      const current = await scope.inspect(temporaryPath);
      if (current.stats) {
        if (!sameEntry(identity, current.stats)) throw new WorkspaceError('UNSAFE_PATH');
        try { await unlink(current.filename); }
        catch (cleanupCause) { if (systemCode(cleanupCause) !== 'ENOENT') throw cleanupCause; }
      }
    }
    throw cause;
  }
}
