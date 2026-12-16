import { WorkspaceError } from '@openge/forge-workspace-fs';
import { type Catalog, type Revision, maxParts, partBytes } from './catalog.js';
import { type Blocks, checkAbort, opfsError } from './blocks.js';
import type { Lease } from './locks.js';
import type { OpfsFileInfo, OpfsWriter } from './contracts.js';

export class Writer implements OpfsWriter {
  private pending: Promise<unknown> | undefined;
  private closing: Promise<void> | undefined;
  private failed = false;
  private published = false;
  private buffer: Uint8Array<ArrayBuffer> | undefined;
  private filled = 0;
  private total = 0;
  private saved: number;

  constructor(private readonly path: string, private readonly revision: Revision,
    private readonly catalog: Catalog, private readonly blocks: Blocks, private readonly lease: Lease,
    private readonly lifetime: AbortSignal, private readonly signal: AbortSignal | undefined,
    private readonly release: () => void) {
    this.total = revision.parts.reduce((sum, part) => sum + part.byteLength, 0);
    this.saved = revision.parts.length;
  }

  get byteLength() { return this.total; }

  private check(signal?: AbortSignal) {
    checkAbort(this.lifetime, this.signal, signal);
    this.lease.check();
  }

  private operation<T>(action: () => Promise<T>): Promise<T> {
    if (this.pending || this.failed || this.closing || this.published) return Promise.reject(new WorkspaceError('WORKSPACE_STALE'));
    const pending = Promise.resolve().then(action).catch(error => {
      this.failed = true;
      throw opfsError(error);
    }).finally(() => { this.pending = undefined; });
    this.pending = pending;
    return pending;
  }

  private async flush() {
    if (!this.buffer || !this.filled) return;
    const { id, parts } = this.revision;
    if (parts.length >= maxParts) throw new WorkspaceError('FILE_TOO_LARGE');
    parts.push(await this.blocks.put(id, parts.length, this.buffer.subarray(0, this.filled)));
    this.filled = 0;
  }

  write(bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    if (!(bytes instanceof Uint8Array)) return Promise.reject(new WorkspaceError('INVALID_OPTIONS'));
    if (bytes.byteLength > 8 * partBytes) return Promise.reject(new WorkspaceError('FILE_TOO_LARGE'));
    const owned = new Uint8Array(bytes);
    return this.operation(async () => {
      this.check(signal);
      for (let offset = 0; offset < owned.byteLength;) {
        this.buffer ??= new Uint8Array(partBytes);
        const count = Math.min(partBytes - this.filled, owned.byteLength - offset);
        this.buffer.set(owned.subarray(offset, offset + count), this.filled);
        this.filled += count;
        offset += count;
        if (this.filled === partBytes) { await this.flush(); this.check(signal); }
      }
      this.total += owned.byteLength;
    });
  }

  checkpoint(signal?: AbortSignal) {
    return this.operation(async () => {
      this.check(signal);
      await this.flush();
      this.check(signal);
      try { await this.catalog.save(this.path, this.revision, () => this.check(signal)); }
      catch (error) { this.check(signal); throw error; }
      this.saved = this.revision.parts.length;
      return { byteLength: this.total };
    });
  }

  commit(expected?: OpfsFileInfo, signal?: AbortSignal) {
    if (expected !== undefined && (!expected || !Number.isSafeInteger(expected.byteLength) || expected.byteLength < 0
      || typeof expected.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expected.sha256))) {
      return Promise.reject(new WorkspaceError('INVALID_OPTIONS'));
    }
    const match = expected && { byteLength: expected.byteLength, sha256: expected.sha256 };
    return this.operation(async () => {
      const check = () => this.check(signal);
      check();
      await this.flush();
      const info = await this.blocks.verify(this.revision, check);
      if (info.byteLength !== this.total || (match && (info.sha256 !== match.sha256 || info.byteLength !== match.byteLength))) {
        throw new WorkspaceError('CORRUPT_DATA');
      }
      try { await this.catalog.publish(this.path, this.revision, info, check); }
      catch (error) { check(); throw error; }
      this.published = true;
      try { await this.blocks.collect(); }
      catch { throw new WorkspaceError('WORKSPACE_CLEANUP_FAILED'); }
      finally { await this.finish(); }
      return info;
    });
  }

  private async finish() {
    this.buffer = undefined;
    await this.lease.release();
    this.release();
  }

  abort({ keepPartial = false } = {}): Promise<void> {
    this.closing ??= this.stop(keepPartial);
    return this.closing;
  }

  private async stop(keepPartial: boolean) {
    await this.pending?.catch(() => undefined);
    if (this.published) return;
    try {
      this.lease.check();
      if (keepPartial && this.saved > 0) await this.blocks.trim(this.revision.id, this.saved);
      else {
        await this.catalog.discard(this.path, this.revision);
        await this.blocks.collect();
      }
    } catch (error) { throw opfsError(error); }
    finally { await this.finish(); }
  }
}
