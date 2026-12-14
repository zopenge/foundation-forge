import { constants as bufferLimits } from 'node:buffer';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import type { FileSnapshot, FileSnapshotOptions } from './contracts.js';
import { FileSnapshotError, sourceFailure } from './errors.js';
import { assertIdentity, identifySource, inspectPath } from './source.js';

const byteCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

async function readBytes(handle: FileHandle, size: number, assertActive: () => void): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  let count = 0;
  while (count < size) {
    assertActive();
    const { bytesRead } = await handle.read(bytes, count, Math.min(65_536, size - count), count);
    assertActive();
    if (!bytesRead) throw new FileSnapshotError('INTEGRITY_MISMATCH');
    count += bytesRead;
  }
  // 独立探测 EOF，既不按预算上限分配，也不因源文件增长扩容。
  const extra = await handle.read(new Uint8Array(1), 0, 1, size);
  assertActive();
  if (extra.bytesRead !== 0) throw new FileSnapshotError('INTEGRITY_MISMATCH');
  return bytes;
}

async function readAndClose(target: string, before: BigIntStats, assertActive: () => void): Promise<Uint8Array> {
  assertActive();
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let result: Uint8Array | FileSnapshotError;
  let closed = true;
  try {
    assertIdentity(before, await inspectPath(target, assertActive));
    assertIdentity(before, await handle.stat({ bigint: true }));
    assertActive();
    const bytes = await readBytes(handle, Number(before.size), assertActive);
    assertIdentity(before, await handle.stat({ bigint: true }));
    assertActive();
    assertIdentity(before, await lstat(target, { bigint: true }));
    assertActive();
    result = bytes;
  } catch (error) { result = sourceFailure(error); }
  finally {
    try { await handle.close(); }
    catch { closed = false; }
  }
  if (!closed) throw new FileSnapshotError('CLOSURE_UNCONFIRMED', result instanceof FileSnapshotError ? result.code : undefined);
  if (result instanceof FileSnapshotError) throw result;
  return result;
}

export async function captureFileSnapshot(options: FileSnapshotOptions): Promise<FileSnapshot> {
  try {
    if (!options) throw new FileSnapshotError('INVALID_OPTIONS');
    const { rootDirectory, path, hardLinks, maxBytes, expectedByteLength, signal, deadlineMilliseconds } = options;
    if (!byteCount(maxBytes) || (expectedByteLength !== undefined && !byteCount(expectedByteLength))
      || (hardLinks !== 'reject' && hardLinks !== 'allow')
      || (deadlineMilliseconds !== undefined && !Number.isFinite(deadlineMilliseconds))
      || (signal !== undefined && !(signal instanceof AbortSignal))) throw new FileSnapshotError('INVALID_OPTIONS');
    const assertActive = () => {
      if (signal?.aborted) throw new FileSnapshotError('OPERATION_ABORTED');
      if (deadlineMilliseconds !== undefined && performance.now() >= deadlineMilliseconds) throw new FileSnapshotError('BUDGET_EXCEEDED');
    };
    assertActive();
    const { target, before, canonicalPath, verify } = await identifySource(rootDirectory, path, hardLinks, assertActive);
    if (expectedByteLength !== undefined && before.size !== BigInt(expectedByteLength)) throw new FileSnapshotError('INTEGRITY_MISMATCH');
    if (before.size > BigInt(maxBytes) || before.size > BigInt(bufferLimits.MAX_LENGTH)) throw new FileSnapshotError('BUDGET_EXCEEDED');
    const bytes = await readAndClose(target, before, assertActive);
    await verify();
    return { bytes, canonicalPath, verify };
  } catch (error) { throw sourceFailure(error); }
}
