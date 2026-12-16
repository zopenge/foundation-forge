import { calculateBytesIntegrity } from '@openge/forge-artifact-integrity';
import { createArtifactIntegrityAccumulator } from '@openge/forge-artifact-integrity/stream';
import { WorkspaceError } from '@openge/forge-workspace-fs';
import { storageError } from '../database.js';
import type { Catalog, Revision } from './catalog.js';
import type { OpfsFileInfo } from './contracts.js';

export function checkAbort(...signals: (AbortSignal | undefined)[]) {
  if (signals.some(signal => signal?.aborted)) throw new DOMException('Aborted', 'AbortError');
}

export function opfsError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'AbortError') return error;
    if (error.name === 'NotFoundError' || error.name === 'TypeMismatchError') return new WorkspaceError('CORRUPT_DATA');
  }
  return storageError(error);
}

export async function openRoot(name: string) {
  try {
    const root = await navigator.storage.getDirectory();
    const { sha256 } = await calculateBytesIntegrity(new TextEncoder().encode(JSON.stringify(name)));
    const namespace = 'forge-opfs-v1-' + sha256;
    const directory = await root.getDirectoryHandle(namespace, { create: true });
    return { namespace, directory };
  } catch (error) { throw storageError(error, 'STORAGE_UNAVAILABLE'); }
}

export class Blocks {
  constructor(private readonly root: FileSystemDirectoryHandle, private readonly catalog: Catalog) {}

  async collect() {
    for (;;) {
      const ids = await this.catalog.retired();
      if (!ids.length) return;
      for (const id of ids) {
        try { await this.root.removeEntry(id, { recursive: true }); }
        catch (error) {
          if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw storageError(error);
        }
      }
      await this.catalog.collected(ids);
      if (ids.length < 64) return;
    }
  }

  async trim(id: string, count: number) {
    const directory = await this.root.getDirectoryHandle(id, { create: count === 0 });
    for await (const key of directory.keys()) {
      if (!/^(0|[1-9][0-9]*)$/.test(key)) throw new WorkspaceError('CORRUPT_DATA');
      if (Number(key) >= count) await directory.removeEntry(key);
    }
  }

  async put(id: string, index: number, bytes: Uint8Array<ArrayBuffer>) {
    const directory = await this.root.getDirectoryHandle(id, { create: true });
    const file = await directory.getFileHandle(String(index), { create: true });
    const stream = await file.createWritable();
    try {
      await stream.write(bytes);
      await stream.close();
    } catch (error) {
      try { await stream.abort(); }
      catch { throw new WorkspaceError('WORKSPACE_CLEANUP_FAILED'); }
      throw error;
    }
    return calculateBytesIntegrity(bytes);
  }

  async read(id: string, index: number, expected: OpfsFileInfo) {
    const directory = await this.root.getDirectoryHandle(id);
    const handle = await directory.getFileHandle(String(index));
    const file = await handle.getFile();
    if (file.size !== expected.byteLength) throw new WorkspaceError('CORRUPT_DATA');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if ((await calculateBytesIntegrity(bytes)).sha256 !== expected.sha256) throw new WorkspaceError('CORRUPT_DATA');
    return bytes;
  }

  async verify(revision: Revision, check: () => void) {
    const hash = createArtifactIntegrityAccumulator();
    for (const [i, part] of revision.parts.entries()) {
      check();
      hash.update(await this.read(revision.id, i, part));
    }
    check();
    return hash.finish();
  }
}
