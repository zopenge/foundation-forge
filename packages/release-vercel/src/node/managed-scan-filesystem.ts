import { lstatSync, opendirSync, readlinkSync, realpathSync, statfsSync } from 'node:fs';
import type { ManagedScanFilesystem } from './managed-scan-channel.js';

export const linuxScanFilesystem: ManagedScanFilesystem = {
  lstat: lstatSync, readlink: readlinkSync, realpath: realpathSync.native, statfs: statfsSync,
  readFileHint(path) {
    const file = lstatSync(path);
    return file.isFile() ? file.size : file;
  },
  opendir(path) {
    const directory = opendirSync(path, { bufferSize: 128 });
    return {
      close: () => directory.closeSync(),
      *[Symbol.iterator]() {
        try { for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) yield entry; }
        finally { directory.closeSync(); }
      },
    };
  },
};
