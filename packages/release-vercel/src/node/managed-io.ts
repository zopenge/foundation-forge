import { lstat, open, opendir, readlink, realpath, rename, statfs, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import type { FileIdentity, ManagedPaths, MeasureManagedUsage, MetadataFile } from './managed-state-contracts.js';
import { record, ReleaseError } from './errors.js';
import type { Dirent } from 'node:fs';
import type { ManagedScanFilesystem, ManagedUsageProgress } from './managed-scan-channel.js';
import { timeManagedObservation } from './managed-timing.js';
import { currentManagedScanner } from './managed-scan-client.js';

const asyncFilesystem: ManagedScanFilesystem = { lstat, opendir, readlink, realpath, statfs };

export const within = (root: string, path: string): boolean => {
  const value = relative(root, path); return value === '' || (!isAbsolute(value) && value !== '..' && !value.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`));
};
export const fileIdentity = async (path: string): Promise<FileIdentity> => { const stat = await lstat(path, { bigint: true }); return { dev: stat.dev.toString(), ino: stat.ino.toString() }; };
export const sameIdentity = (a: { readonly dev?: unknown; readonly ino?: unknown }, b: { readonly dev?: unknown; readonly ino?: unknown }): boolean => {
  const canonical = (value: unknown) => typeof value === 'bigint' ? value.toString() : typeof value === 'string' && /^\d+$/u.test(value) ? value : undefined;
  const dev = canonical(a.dev), ino = canonical(a.ino); return dev !== undefined && ino !== undefined && dev === canonical(b.dev) && ino === canonical(b.ino);
};
export async function pathExists(path: string, files: Pick<ManagedScanFilesystem, 'lstat'> = asyncFilesystem): Promise<boolean> {
  try { await files.lstat(path); return true; } catch (error) { if (record(error).code === 'ENOENT') return false; throw error; }
}
export async function assertPathChain(root: string, path: string): Promise<void> {
  if (!within(root, path)) throw new ReleaseError('SLOT_PATH');
  const parts = relative(root, path).split(/[\\/]/u).filter(Boolean);
  let current = root;
  for (let index = -1; index < parts.length; index++) {
    if (index >= 0) current = resolve(current, parts[index] ?? '');
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || await realpath(current) !== current) throw new ReleaseError('SLOT_PATH', { reason: 'LINK_ANCESTOR' });
      if (!stat.isDirectory() && index < parts.length - 1) throw new ReleaseError('SLOT_PATH');
    } catch (error) { if (record(error).code === 'ENOENT') return; throw error; }
  }
}
export async function readBoundedText(path: string, maxBytes = 1_048_576, expected?: MetadataFile): Promise<string | undefined> {
  let handle;
  try {
    const before = await lstat(path, { bigint: true });
    if (!before.isFile() || before.size > BigInt(maxBytes)) throw new ReleaseError('SLOT_STATE', { reason: 'FILE_SIZE_OR_TYPE' });
    handle = await open(path, 'r');
    const after = await handle.stat({ bigint: true });
    if (!sameIdentity(before, after)) throw new ReleaseError('SLOT_STATE', { reason: 'FILE_REPLACED' });
    if (expected && !sameIdentity(expected.identity, after)) throw new ReleaseError('SLOT_STATE', { reason: 'HISTORY_CONTENT_CHANGED' });
    const bytes = Buffer.alloc(maxBytes + 1); let offset = 0;
    while (offset < bytes.length) { const result = await handle.read(bytes, offset, bytes.length - offset, null); if (result.bytesRead === 0) break; offset += result.bytesRead; }
    if (offset > maxBytes) throw new ReleaseError('SLOT_STATE', { reason: 'FILE_SIZE' });
    const content = bytes.subarray(0, offset);
    if (expected && createHash('sha256').update(content).digest('hex') !== expected.sha256)
      throw new ReleaseError('SLOT_STATE', { reason: 'HISTORY_CONTENT_CHANGED' });
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch (error) {
    if (record(error).code === 'ENOENT') return undefined;
    if (error instanceof ReleaseError) throw error;
    throw new ReleaseError('SLOT_STATE', { reason: 'JSON_READ' });
  } finally { await handle?.close(); }
}
export async function readBoundedJson(path: string, maxBytes = 1_048_576, expected?: MetadataFile): Promise<unknown> {
  const text = await readBoundedText(path, maxBytes, expected);
  try { return text === undefined ? undefined : JSON.parse(text) as unknown; }
  catch { throw new ReleaseError('SLOT_STATE', { reason: 'JSON_READ' }); }
}
async function assertInternalLink(root: string, path: string, active: () => void, files: ManagedScanFilesystem): Promise<void> {
  try {
    if (!within(root, await files.realpath(path))) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'EXTERNAL_LINK' });
    return;
  } catch (error) { if (record(error).code !== 'ENOENT') throw error; }
  const separators = (value: string) => process.platform === 'win32' ? value.replaceAll('\\', '/') : value;
  const compare = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const rootText = separators(root);
  let current = dirname(path), pending: string[] = [], hops = 1;
  const follow = (target: string) => {
    let value = separators(target);
    if (isAbsolute(target)) {
      if (compare(value) !== compare(rootText) && !compare(value).startsWith(`${compare(rootText)}/`)) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'EXTERNAL_LINK' });
      current = root; value = value.slice(rootText.length);
    } else if (process.platform === 'win32' && /^[a-z]:/iu.test(value)) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'LINK_TARGET_UNKNOWN' });
    pending = [...value.split('/').filter(Boolean), ...pending];
  };
  follow(await files.readlink(path));
  // 保留原始组件顺序，先解析已有链接，再解释后续 ..；不能提前作词法折叠。
  while (pending.length > 0) {
    active(); const part = pending.shift();
    if (!part || part === '.') continue;
    if (part === '..') {
      current = dirname(current);
      if (!within(root, current)) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'EXTERNAL_LINK' });
      continue;
    }
    const candidate = resolve(current, part);
    if (!within(root, candidate)) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'EXTERNAL_LINK' });
    let stat;
    try { stat = await files.lstat(candidate); }
    catch (error) {
      if (record(error).code !== 'ENOENT') throw error;
      if (pending.includes('..')) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'LINK_TARGET_UNKNOWN' });
      return;
    }
    if (stat.isSymbolicLink()) {
      if (hops++ >= 40) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'LINK_RESOLUTION_LIMIT' });
      follow(await files.readlink(candidate));
    } else {
      if (!stat.isDirectory() && pending.length > 0) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'LINK_ANCESTOR_TYPE' });
      current = candidate;
    }
  }
}
const entryLimit = 500_000;
const canRescanUsage = (error: unknown): boolean => error instanceof ReleaseError
  ? error.code === 'BUDGET_UNKNOWN' && error.details.rescanBlockedBy === undefined && (
    error.details.reason === 'IO_OBSERVATION' && error.details.ioCode === 'ENOENT'
    || error.details.reason === 'DIRECTORY_REPLACED' && error.details.change === 'identity' && error.details.scope === 'checkout-entry')
  : record(error).code === 'ENOENT';
const directoryScope = (paths: ManagedPaths, path: string) => path === paths.slotRoot ? 'slot-root'
  : path === paths.checkoutRoot ? 'checkout-root' : within(resolve(paths.checkoutRoot, '.git'), path) ? 'checkout-metadata'
    : within(paths.checkoutRoot, path) ? 'checkout-entry' : 'slot-entry';
async function assertDirectoryIdentity(paths: ManagedPaths, path: string, before: { readonly dev: bigint; readonly ino: bigint },
  files = asyncFilesystem): Promise<void> {
  const after = await files.lstat(path, { bigint: true });
  let change: 'link' | 'type' | 'namespace' | 'identity' | undefined;
  if (after.isSymbolicLink()) change = 'link';
  else if (!after.isDirectory()) change = 'type';
  else {
    const canonical = await files.realpath(path);
    if (canonical !== path) {
      // 目录在取规范路径时被移走，只在原入口确实消失时复用已有的 ENOENT 整扫重试。
      // 可见的命名空间替换、跨检出边界和身份变化仍按原规则拒绝。
      if (directoryScope(paths, path) === 'checkout-entry' && directoryScope(paths, canonical) === 'checkout-entry'
        && before.dev === after.dev && before.ino === after.ino) {
        await files.lstat(path, { bigint: true });
      }
      change = 'namespace';
    } else if (before.dev !== after.dev || before.ino !== after.ino) change = 'identity';
  }
  if (change) {
    const entry = relative(paths.slotRoot, path) || '.', bounded = Array.from(entry).slice(0, 512).join('');
    throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'DIRECTORY_REPLACED', change, scope: directoryScope(paths, path),
      entry: bounded, entryTruncated: bounded !== entry,
      before: { dev: before.dev.toString(), ino: before.ino.toString() }, after: { dev: after.dev.toString(), ino: after.ino.toString() } });
  }
}
interface ManagedDirectoryEntry { readonly name: string; readonly kind: 'file' | 'directory' | 'other' }
export async function readManagedDirectoryEntries(path: string, maxEntries: number, signal?: AbortSignal,
  progress?: ManagedUsageProgress, inspectEntry?: () => void, files = asyncFilesystem): Promise<ManagedDirectoryEntry[]> {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || maxEntries > entryLimit) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'ENTRY_LIMIT' });
  const active = () => { if (signal?.aborted) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'OBSERVATION_DEADLINE' }); };
  const directory = await files.opendir(path, process.platform === 'win32' ? { bufferSize: 128 } : undefined);
  if (signal?.aborted) { await directory.close(); active(); }
  if (progress) progress.phase = 'directory-read';
  const children: ManagedDirectoryEntry[] = [];
  // Windows 搜索句柄会阻止安装器重命名子树；先关闭一层枚举，再逐项读取新鲜元数据。
  const remember = (entry: Dirent) => {
    active();
    if (children.length >= maxEntries) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'ENTRY_LIMIT' });
    inspectEntry?.();
    // 枚举类型只选择观察方式与重扫资格，文件计数仍依赖新鲜的 lstat。
    children.push({ name: entry.name, kind: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'other' });
  };
  if (Symbol.iterator in directory) for (const entry of directory) remember(entry);
  else for await (const entry of directory) remember(entry);
  return children;
}
export function measureManagedUsageOnce(paths: ManagedPaths, signal?: AbortSignal, progress?: ManagedUsageProgress): Promise<{ bytes: number; freeBytes: number }> {
  const scanner = currentManagedScanner();
  return scanner ? scanner.scan(paths, signal, progress) : scanManagedUsage(paths, signal, progress);
}
export async function scanManagedUsage(paths: ManagedPaths, signal?: AbortSignal, progress?: ManagedUsageProgress,
  files = asyncFilesystem): Promise<{ bytes: number; freeBytes: number }> {
  let bytes = 0, entries = 0, pendingEntries = 0;
  // Windows 并行读取有界的目录元数据。每轮仍独立验证每个条目和目录身份。
  let availableBranches = process.platform === 'win32' ? 15 : 3;
  let failed = false, failure: unknown, rescanBlockedBy: string | undefined;
  const phase = (value: ManagedUsageProgress['phase']) => { if (progress) { progress.phase = value; progress.entriesVisited = entries; } };
  const fail = (error: unknown, path?: string, operation?: 'directory-validation') => {
    if (!canRescanUsage(error)) {
      const reason = error instanceof ReleaseError ? error.details.reason : undefined;
      if (rescanBlockedBy === undefined) progress?.failureWitness?.block(error, paths, { path, operation });
      rescanBlockedBy ??= typeof reason === 'string' ? reason : 'IO_OBSERVATION';
    }
    if (!failed) { progress?.failureWitness?.first(error, paths, { path, operation }); failed = true; failure = error; } return failure;
  };
  const active = () => {
    if (failed) throw failure;
    if (signal?.aborted) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'OBSERVATION_DEADLINE' });
  };
  const reserveEntry = () => {
    active();
    if (entries + pendingEntries >= entryLimit) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'ENTRY_LIMIT' });
    pendingEntries++;
  };
  const visit = async (path: string, hint: ManagedDirectoryEntry['kind'] = 'other'): Promise<void> => {
    const branches = new Set<Promise<void>>();
    let directoryBefore: { readonly dev: bigint; readonly ino: bigint } | undefined, directoryChecked = false;
    let ordinary = hint !== 'other';
    try {
    active();
    if (++entries > entryLimit) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'ENTRY_LIMIT' });
    phase('entry');
    const first = hint === 'file' ? files.readFileHint?.(path) : undefined;
    if (typeof first === 'number') {
      if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(bytes + first))
        throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'SIZE_OVERFLOW' });
      bytes += first;
      return;
    }
    if (first && !first.isDirectory() && !first.isSymbolicLink()) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'FILE_TYPE' });
    const stat = await files.lstat(path, { bigint: true });
    if (first && (first.isDirectory() !== stat.isDirectory() || first.isSymbolicLink() !== stat.isSymbolicLink()
      || !Number.isSafeInteger(first.dev) || !Number.isSafeInteger(first.ino)
      || BigInt(first.dev) !== stat.dev || BigInt(first.ino) !== stat.ino))
      throw new ReleaseError('BUDGET_UNKNOWN', { reason: first.isSymbolicLink() ? 'LINK_REPLACED' : 'DIRECTORY_REPLACED' });
    const isDirectory = stat.isDirectory(), isFile = stat.isFile();
    ordinary = isDirectory || isFile;
    if (stat.isSymbolicLink()) {
      phase('link');
      await assertInternalLink(paths.slotRoot, path, active, files);
      if (!sameIdentity(stat, await files.lstat(path, { bigint: true }))) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'LINK_REPLACED' });
      bytes += Number(stat.size);
    } else if (isDirectory) {
      directoryBefore = stat;
      phase('directory-open');
      // 已访问与所有祖先尚待处理的名称共用原条目上限，不能为关闭句柄引入无界快照。
      const children = await readManagedDirectoryEntries(path, entryLimit - entries - pendingEntries, signal, progress, reserveEntry, files);
      for (const [index, child] of children.entries()) {
        active(); pendingEntries--;
        // 不等待分支许可；没有空位时沿当前分支前进，避免递归持有许可后互相等待。
        // 文件和目录共用原有分支额度；每项仍重新读取元数据，不复用枚举类型。
        const childPath = resolve(path, child.name);
        if (availableBranches === 0 || index === children.length - 1) await visit(childPath, child.kind);
        else {
          availableBranches--;
          const branch: Promise<void> = visit(childPath, child.kind).catch(error => { fail(error); })
            .finally(() => { availableBranches++; branches.delete(branch); });
          branches.add(branch);
        }
        phase('directory-read');
      }
      await Promise.all(branches);
      // 释放搜索句柄后重新核对目录；不返回已变化子树的部分计数。
      active(); await assertDirectoryIdentity(paths, path, stat, files); directoryChecked = true;
    } else if (isFile) bytes += Number(stat.size);
    else throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'FILE_TYPE' });
    if (!Number.isSafeInteger(bytes)) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'SIZE_OVERFLOW' });
    } catch (error) {
      if (!failed && progress && directoryScope(paths, path) === 'checkout-entry') {
        const raw = record(error), argument = raw.path;
        progress.checkoutPayloadChanged = error instanceof ReleaseError
          ? error.details.reason === 'DIRECTORY_REPLACED' && error.details.change === 'identity'
          : ordinary && raw.code === 'ENOENT'
            && typeof argument === 'string' && isAbsolute(argument) && relative(path, argument) === '';
      }
      throw fail(error, path);
    }
    finally {
      await Promise.all(branches);
      // 可重试首错不能省略在途目录的末尾复核；已知链接或命名空间更换必须阻止重扫。
      if (directoryBefore && !directoryChecked && failed && !rescanBlockedBy && !signal?.aborted && canRescanUsage(failure)) {
        try { await assertDirectoryIdentity(paths, path, directoryBefore, files); }
        catch (error) { fail(error, path, 'directory-validation'); }
      }
    }
  };
  try {
    const assertRoot = async () => {
      if (!sameIdentity(await files.lstat(paths.sourceRoot, { bigint: true }), paths.sourceIdentity) || await files.realpath(paths.sourceRoot) !== paths.sourceRoot
        || !sameIdentity(await files.lstat(paths.slotRoot, { bigint: true }), paths.slotIdentity) || await files.realpath(paths.slotRoot) !== paths.slotRoot) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'ROOT_REPLACED' });
    };
    phase('root'); await assertRoot();
    await visit(paths.slotRoot);
    phase('anchor');
    if (await pathExists(paths.anchorPath, files)) {
      const stat = await files.lstat(paths.anchorPath);
      if (!stat.isFile()) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'ANCHOR_TYPE' });
      bytes += stat.size;
    }
    phase('volume'); const volume = await files.statfs(paths.slotRoot, { bigint: true });
    phase('root'); await assertRoot();
    active();
    const available = volume.bavail * volume.bsize;
    if (available < 0n || available > BigInt(Number.MAX_SAFE_INTEGER)) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'VOLUME_SIZE' });
    phase('complete'); return { bytes, freeBytes: Number(available) };
  } catch (error) {
    const observed = error instanceof ReleaseError ? error : new ReleaseError('BUDGET_UNKNOWN', { reason: 'IO_OBSERVATION', ioCode: record(error).code,
      entry: typeof record(error).path === 'string' ? relative(paths.slotRoot, String(record(error).path)) : undefined });
    if (rescanBlockedBy && canRescanUsage(observed)) {
      const blocked = new ReleaseError(observed.code, { ...observed.details, rescanBlockedBy });
      progress?.failureWitness?.selected(error, blocked, paths); throw blocked;
    }
    progress?.failureWitness?.selected(error, observed, paths);
    throw observed;
  }
}
function waitForUsageRescan(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>(accept => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); accept(); };
    const timer = setTimeout(finish, milliseconds);
    if (signal?.aborted) finish();
    else signal?.addEventListener('abort', finish, { once: true });
  });
}

export async function measureManagedUsage(paths: ManagedPaths, signal?: AbortSignal, scan = measureManagedUsageOnce,
  progress?: ManagedUsageProgress, deadline?: number): Promise<{ bytes: number; freeBytes: number }> {
  const active = () => { if (signal?.aborted) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'OBSERVATION_DEADLINE' }); };
  active();
  const checkout = await lstat(paths.checkoutRoot, { bigint: true }).catch((error: unknown) => {
    if (record(error).code === 'ENOENT') return undefined;
    throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'IO_OBSERVATION', ioCode: record(error).code, entry: 'checkout' });
  });
  const assertCheckout = async () => {
    active();
    if (!checkout) return;
    try { await assertDirectoryIdentity(paths, paths.checkoutRoot, checkout); active(); }
    catch (error) {
      if (error instanceof ReleaseError) throw error;
      throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'CHECKOUT_UNCONFIRMED', ioCode: record(error).code, entry: 'checkout' });
    }
  };
  for (let attempt = 0; ; attempt++) {
    if (progress) progress.checkoutPayloadChanged = false;
    try { const value = await timeManagedObservation('disk', () => scan(paths, signal, progress)); await assertCheckout(); return value; }
    catch (error) {
      // 普通子树变化只能丢弃整扫；根、链接与命名空间变化不能借重扫重新绑定。
      if (attempt >= 2 || !(error instanceof ReleaseError) || !canRescanUsage(error)
        || error.details.reason === 'DIRECTORY_REPLACED' && !checkout) throw error;
      await assertCheckout();
      // 只给已观察到的普通 checkout 子树变化留出稳定时间，沿用整次观察的截止时间。
      if (checkout && progress?.checkoutPayloadChanged && deadline !== undefined) {
        const remaining = () => deadline - performance.now();
        const available = Math.ceil(remaining());
        if (available > 0) await waitForUsageRescan(Math.min(250 * (attempt + 1), available), signal);
        active();
        if (remaining() <= 0) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'OBSERVATION_DEADLINE' });
        await assertCheckout();
        if (remaining() <= 0) throw new ReleaseError('BUDGET_UNKNOWN', { reason: 'OBSERVATION_DEADLINE' });
      }
    }
  }
}
export async function atomicJson(path: string, value: unknown, maxBytes: number, paths: ManagedPaths, guard: () => Promise<void>, maxTotal: number, minFree: number,
  beforeCommit?: (prepared: MetadataFile) => Promise<void>, measure?: MeasureManagedUsage): Promise<void> {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
  if (bytes.length > maxBytes) throw new ReleaseError('BUDGET_EXCEEDED', { reason: 'METADATA_LIMIT' });
  await guard();
  const usage = await (measure ? measure() : measureManagedUsage(paths));
  // 原文件与原子替换的临时文件会短暂共存，按写入峰值准入。
  if (usage.bytes + bytes.length > maxTotal || usage.freeBytes - bytes.length < minFree) throw new ReleaseError('BUDGET_EXCEEDED', { reason: 'METADATA_ADMISSION' });
  const temporary = resolve(dirname(path), `.${path.slice(dirname(path).length + 1)}.next`);
  const handle = await open(temporary, 'wx'), created = await handle.stat({ bigint: true });
  const prepared = { identity: { dev: created.dev.toString(), ino: created.ino.toString() }, sha256: createHash('sha256').update(bytes).digest('hex') };
  let renamed = false;
  const intact = async () => sameIdentity(created, await lstat(temporary, { bigint: true }))
    && await readBoundedText(temporary, maxBytes) === bytes.toString('utf8');
  try {
    await handle.writeFile(bytes); await handle.sync(); await handle.close();
    // 在目标替换前持久预告暂存文件的精确身份，恢复可区分 rename 两侧的合法状态。
    await beforeCommit?.(prepared);
    for (let attempt = 0; ; attempt++) {
      await guard();
      if (!await intact()) throw new ReleaseError('SLOT_STATE', { reason: 'METADATA_TEMP_REPLACED' });
      try {
        await rename(temporary, path); renamed = true; break;
      } catch (error) {
        // Windows readers can briefly hold the target against an atomic replacement.
        if (process.platform !== 'win32' || record(error).code !== 'EPERM' || attempt >= 3) throw error;
        await delay(20 * 2 ** attempt);
      }
    }
  } finally {
    await handle.close();
    if (!renamed) {
      // 已知失败不遗留本次完整暂存文件；未知归属/内容与崩溃残留仍由恢复门禁处理。
      try { await guard(); if (await pathExists(temporary) && await intact()) await unlink(temporary); } catch { /* 保留首错，不清理无法证明归属的文件。 */ }
    }
  }
}
