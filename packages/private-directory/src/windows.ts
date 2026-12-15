import { parse } from 'node:path';
import type { BigIntStats } from 'node:fs';
import type { PrivateDirectory } from './contracts.js';
import { failure, PrivateDirectoryError } from './errors.js';
import { directoryGuard } from './guard.js';
import { bindSecurity } from './windows-security.js';

export async function createWindowsNtfsPrivateDirectory(): Promise<PrivateDirectory> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new PrivateDirectoryError('UNSUPPORTED_PLATFORM');
  try {
    const k = (await import('koffi')).default;
    if (k.version !== '3.3.3') throw new PrivateDirectoryError('UNSUPPORTED_PLATFORM');
    return bind(k);
  } catch (error) {
    if (error instanceof PrivateDirectoryError) throw error;
    throw new PrivateDirectoryError('UNSUPPORTED_PLATFORM');
  }
}

function bind(k: typeof import('koffi').default): PrivateDirectory {
  const lib = k.load('kernel32.dll');
  const open = lib.func('void * __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)');
  const close = lib.func('int32_t __stdcall CloseHandle(void *)');
  const details = lib.func('int32_t __stdcall GetFileInformationByHandle(void *, void *)');
  const driveType = lib.func('uint32_t __stdcall GetDriveTypeW(str16)');
  const volumeInfo = lib.func('int32_t __stdcall GetVolumeInformationByHandleW(void *, void *, uint32_t, void *, void *, void *, void *, uint32_t)');
  const security = bindSecurity(k, lib);
  function visit(path: string, access: number, check: (handle: bigint) => void) {
    // FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT，拒绝跟随目录联接。
    const handle: bigint | null = open(path, access, 7, null, 3, 0x02200000, null);
    if (handle === null || handle === -1n || handle === 0xffffffffffffffffn) throw new PrivateDirectoryError('IO_FAILED');
    let problem: PrivateDirectoryError | undefined;
    try { check(handle); }
    catch (error) { problem = failure(error); }
    if (!close(handle)) throw new PrivateDirectoryError('CLOSURE_UNCONFIRMED', problem?.code);
    if (problem) throw problem;
  }

  function checkIdentity(handle: bigint, info: BigIntStats) {
    const data = Buffer.alloc(52); // BY_HANDLE_FILE_INFORMATION
    if (!details(handle, data)) throw new PrivateDirectoryError('IO_FAILED');
    const attributes = data.readUInt32LE(0);
    if ((attributes & 0x400) || Boolean(attributes & 0x10) !== info.isDirectory()
      || (info.isFile() && data.readUInt32LE(40) !== 1)) throw new PrivateDirectoryError('INVALID_PATH');
    const ino = (BigInt(data.readUInt32LE(44)) << 32n) + BigInt(data.readUInt32LE(48));
    if (ino !== info.ino || BigInt(data.readUInt32LE(28)) !== info.dev) throw new PrivateDirectoryError('IDENTITY_CHANGED');
  }

  return directoryGuard({
    checkRoot(path) {
      if (path.startsWith('\\\\') || driveType(parse(path).root) !== 3) throw new PrivateDirectoryError('UNSUPPORTED_PLATFORM');
      visit(path, 0x80, handle => {
        const fileSystem = Buffer.alloc(128);
        const flags = Buffer.alloc(4);
        if (!volumeInfo(handle, null, 0, null, null, flags, fileSystem, 64)) throw new PrivateDirectoryError('IO_FAILED');
        if (!(flags.readUInt32LE(0) & 8) || fileSystem.toString('utf16le').split('\0', 1)[0] !== 'NTFS') {
          throw new PrivateDirectoryError('UNSUPPORTED_PLATFORM');
        }
      });
    },
    async create(path) { return security.create(path); },
    check(path, info) {
      visit(path, 0x20080, handle => {
        checkIdentity(handle, info);
        security.verify(handle, info.isDirectory());
      });
    },
  });
}
