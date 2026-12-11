import { archiveSafetyErrorCodes, type ArchiveEntry } from './contracts.js';
import { ArchiveSafetyError } from './errors.js';

export function rejectArchivePathConflicts(entries: readonly ArchiveEntry[], caseSensitive: boolean): void {
  const ordered = entries.map(({ kind, path }) => {
    const name = path.endsWith('/') ? path.slice(0, -1) : path;
    // 统一添加末尾分隔符，使显式成员和隐式后代在排序结果中相邻。
    return { key: `${caseSensitive ? name : name.toLowerCase()}/`, kind, name, path };
  }).sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (!previous || !current) continue;
    if (previous.key === current.key || (previous.kind === 'file' && current.key.startsWith(previous.key))) {
      throw new ArchiveSafetyError(archiveSafetyErrorCodes.entryPathConflict, { path: current.path });
    }
    if (caseSensitive) continue;
    const left = previous.name.split('/');
    const right = current.name.split('/');
    for (let part = 0; part < Math.min(left.length, right.length); part += 1) {
      const leftPart = left[part];
      const rightPart = right[part];
      if (leftPart === rightPart) continue;
      if (leftPart?.toLowerCase() === rightPart?.toLowerCase()) {
        throw new ArchiveSafetyError(archiveSafetyErrorCodes.entryPathConflict, { path: current.path });
      }
      break;
    }
  }
}
