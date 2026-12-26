# @openge/forge-archive-tar

Inspect a TAR or gzipped TAR in memory on Node.js 22.14 or later. No filesystem writes.

```js
import { readFile } from 'node:fs/promises';
import { inspectTarArchive } from '@openge/forge-archive-tar';

const { entries, summary } = await inspectTarArchive(await readFile('bundle.tgz'), {
  format: 'tgz',
  readFiles: ['docs/index.txt'],
  limits: { maxTarBytes: 32 * 1024 ** 2, maxRetainedBytes: 4096 },
});
console.log(summary, entries.find(entry => entry.path === 'docs/index.txt').bytes);
```

Choose `tar` or `tgz` explicitly. The reader snapshots the input, checks the entire archive, and returns entries in archive order. Files have an uncompressed byte count and lowercase SHA-256 hex digest. Only exact paths requested in `readFiles` retain bytes. Each must exist as a regular file. Set `pathCaseSensitivity` to `case-insensitive` to detect additional path collisions.

The supported subset includes ordinary files and directories, USTAR prefixes, GNU long names and limited PAX metadata. Unsupported records, links, unsafe or conflicting paths, missing end blocks and invalid padding fail the operation. No partial results are returned. Callers own the allowed file list, trust policy and any subsequent extraction.

See `tarArchiveDefaultLimits` for the independent input, decoded TAR, metadata, entry count, file size, total file data and retained byte budgets. Values must be positive safe integers. Supply an optional `signal` to cancel. Inspect `TarArchiveError.code` for structured failures.
