import {
  inspectTarArchive, type TarArchiveInspection, type TarArchiveReadOptions, type TarArchiveErrorCode,
} from '@openge/forge-archive-tar';

const options: TarArchiveReadOptions = {
  format: 'tgz', pathCaseSensitivity: 'case-insensitive', limits: { maxEntries: 4 }, readFiles: ['metadata.json'],
};
const result: Promise<TarArchiveInspection> = inspectTarArchive(new Uint8Array(), options);
const code: TarArchiveErrorCode = 'LIMIT_EXCEEDED';
export { code, result };
