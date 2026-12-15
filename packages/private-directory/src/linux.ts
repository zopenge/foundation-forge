import { mkdir } from 'node:fs/promises';
import type { PrivateDirectory } from './contracts.js';
import { PrivateDirectoryError } from './errors.js';
import { directoryGuard } from './guard.js';

export async function createLinuxPrivateDirectory(): Promise<PrivateDirectory> {
  if (process.platform !== 'linux' || !process.geteuid) throw new PrivateDirectoryError('UNSUPPORTED_PLATFORM');
  return directoryGuard({
    checkRoot() { /* An existing caller-controlled parent may be shared. */ },
    async create(path) {
      try { await mkdir(path, { mode: 0o700 }); return true; }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false;
        throw error;
      }
    },
    check(_path, info) {
      const uid = process.geteuid?.();
      if (uid === undefined || BigInt(uid) !== info.uid || (info.mode & 0o077n) !== 0n) {
        throw new PrivateDirectoryError('NOT_PRIVATE');
      }
    },
  });
}
