import { ArtifactTransferError, type ArtifactTransferLimits, type ArtifactTransferSession } from './contracts.js';

interface Usage {
  files: number;
  active: number;
  bytes: number;
}
const sessions = new WeakMap<ArtifactTransferSession, Usage>();
const countFields = ['maxFiles', 'maxConcurrentFiles', 'maxChunkBytes'] as const;
const byteFields = ['maxFileBytes', 'maxTotalBytes'] as const;
const timeFields = ['timeoutMilliseconds', 'closeTimeoutMilliseconds'] as const;

export function createArtifactTransferSession(options: ArtifactTransferLimits): ArtifactTransferSession {
  const limits = Object.freeze({ ...options });
  for (const key of [...countFields, ...byteFields, ...timeFields]) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 0) throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  if (countFields.some(key => limits[key] < 1) || timeFields.some(key => limits[key] < 1 || limits[key] > 2_147_483_647)) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  const session = Object.freeze({ limits });
  sessions.set(session, { files: 0, active: 0, bytes: 0 });
  return session;
}

export function reserveFile(session: ArtifactTransferSession) {
  const usage = sessions.get(session);
  if (!usage) throw new ArtifactTransferError('INVALID_OPTIONS');
  const { limits } = session;
  if (usage.active >= limits.maxConcurrentFiles) throw new ArtifactTransferError('CONCURRENCY_LIMIT');
  if (usage.files >= limits.maxFiles) throw new ArtifactTransferError('FILE_COUNT_LIMIT');
  usage.files++;
  usage.active++;
  let fileBytes = 0;
  return {
    // 即使剩余字节为零，源仍需要探测 EOF。最多读取一字节即可区分空文件与超额输入。
    readBudget: Object.freeze({
      get maxChunkBytes() {
        return Math.max(1, Math.min(limits.maxChunkBytes, limits.maxFileBytes - fileBytes, limits.maxTotalBytes - usage.bytes));
      },
    }),
    charge(length: number) {
      if (length > limits.maxChunkBytes) throw new ArtifactTransferError('CHUNK_BYTE_LIMIT');
      if (length > limits.maxFileBytes - fileBytes) throw new ArtifactTransferError('FILE_BYTE_LIMIT');
      if (length > limits.maxTotalBytes - usage.bytes) throw new ArtifactTransferError('TOTAL_BYTE_LIMIT');
      fileBytes += length;
      usage.bytes += length;
    },
    release() { usage.active--; },
  };
}
