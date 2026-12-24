import { createHash } from 'node:crypto';
import { open, rename, statfs, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ManagedPaths, MetadataFile } from './managed-state-contracts.js';
export type { MetadataFile } from './managed-state-contracts.js';
import { assertPathChain, fileIdentity, readBoundedText, sameIdentity } from './managed-io.js';
import { ReleaseError } from './errors.js';

export const metadataReserveBytes = 1_048_576;
export const terminalLimit = 262_144;
export const metadataDigest = (value: string): string => createHash('sha256').update(value).digest('hex');
export const sameMetadataFile = (left: MetadataFile | null, right: MetadataFile | null): boolean =>
  left === null ? right === null : right !== null && left.sha256 === right.sha256 && sameIdentity(left.identity, right.identity);
async function metadataIdentity(path: string) {
  try { return await fileIdentity(path); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}
export async function inspectMetadataFile(path: string, limit = 1_048_576): Promise<MetadataFile | null> {
  const before = await metadataIdentity(path);
  const text = await readBoundedText(path, limit);
  const after = await metadataIdentity(path);
  if (before ? !after || !sameIdentity(before, after) || text === undefined : after || text !== undefined) throw new ReleaseError('SLOT_STATE', { reason: 'METADATA_REPLACED' });
  return text === undefined || !after ? null : { identity: after, sha256: metadataDigest(text) };
}
export async function assertMetadataFile(path: string, expected: MetadataFile | null, limit = 1_048_576): Promise<void> {
  const current = await inspectMetadataFile(path, limit);
  if (!sameMetadataFile(current, expected)) {
    throw new ReleaseError('SLOT_STATE', { reason: 'METADATA_REPLACED' });
  }
}
/** 仅核对元数据边界；故障 payload 仍由独立的执行/预算门禁拒绝。 */
export async function assertMetadataPaths(paths: ManagedPaths): Promise<void> {
  await assertPathChain(paths.sourceRoot, paths.slotRoot); await assertPathChain(paths.sourceRoot, paths.anchorPath);
  if (!sameIdentity(await fileIdentity(paths.sourceRoot), paths.sourceIdentity) || !sameIdentity(await fileIdentity(paths.slotRoot), paths.slotIdentity)
    || paths.sourceIdentity.dev !== paths.slotIdentity.dev) throw new ReleaseError('SLOT_PATH', { reason: 'ROOT_REPLACED' });
  // 根身份确认后并发核对四条独立路径。等待全部结束，再按固定顺序报告首个错误。
  const children = [paths.ownershipPath, paths.statePath, paths.lockPath, paths.recoveryLockPath];
  const checks = await Promise.allSettled(children.map(path => assertPathChain(paths.slotRoot, path)));
  for (const check of checks) if (check.status === 'rejected') throw check.reason;
}
export async function writeReservedMetadata(path: string, value: unknown, paths: ManagedPaths, minFreeBytes: number, guard: () => Promise<void>): Promise<MetadataFile> {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  if (bytes.length > terminalLimit) throw new ReleaseError('BUDGET_EXCEEDED', { reason: 'TERMINAL_LIMIT' });
  await guard(); await assertMetadataPaths(paths); await assertPathChain(paths.slotRoot, path);
  const volume = await statfs(paths.slotRoot, { bigint: true });
  if (volume.bavail * volume.bsize - BigInt(bytes.length) < BigInt(minFreeBytes)) throw new ReleaseError('BUDGET_EXCEEDED', { reason: 'TERMINAL_FREE_SPACE' });
  const temporary = resolve(dirname(path), `.${path.slice(dirname(path).length + 1)}.next`);
  await assertPathChain(paths.slotRoot, temporary);
  const handle = await open(temporary, 'wx');
  let expected: MetadataFile | undefined;
  let renamed = false;
  try {
    // 原始句柄和待写字节是提交依据，不能把替换后的目标重新认作预期文件。
    const created = await handle.stat({ bigint: true });
    expected = { identity: { dev: created.dev.toString(), ino: created.ino.toString() }, sha256: createHash('sha256').update(bytes).digest('hex') };
    await handle.writeFile(bytes); await handle.sync(); await handle.close();
    await guard(); await assertMetadataPaths(paths); await assertPathChain(paths.slotRoot, path);
    if (!sameMetadataFile(expected, await inspectMetadataFile(temporary, bytes.length)))
      throw new ReleaseError('SLOT_STATE', { reason: 'TERMINAL_TEMP_REPLACED' });
    await rename(temporary, path); renamed = true;
    await assertMetadataFile(path, expected, bytes.length);
    return expected;
  } finally {
    await handle.close();
    if (!renamed && expected) {
      // 锁、文件身份或内容不再匹配时保留现场。
      try {
        await guard(); await assertMetadataPaths(paths); await assertPathChain(paths.slotRoot, temporary);
        if (sameMetadataFile(expected, await inspectMetadataFile(temporary, bytes.length))) await unlink(temporary);
      } catch { /* 不掩盖原始写入失败。 */ }
    }
  }
}
