# `@openge/forge-file-snapshot`

Read one regular file under a caller-controlled root into a bounded byte array,
then recheck its identity before using the bytes. The package has a single ESM
entry for Node.js 22.14+ and excludes browser resolution.

## Usage

Given an absolute directory containing `data/input.bin`, capture up to 8 MiB.

```ts
import { captureFileSnapshot } from '@openge/forge-file-snapshot';

async function readInput(rootDirectory: string, signal: AbortSignal) {
  const snapshot = await captureFileSnapshot({
    rootDirectory,
    path: 'data/input.bin',
    maxBytes: 8 * 1024 * 1024,
    hardLinks: 'reject',
    deadlineMilliseconds: performance.now() + 5_000,
    signal,
  });
  await snapshot.verify();
  return snapshot.bytes;
}
```

The path must be relative and use forward slashes. Symlinks and junctions are
rejected throughout the path. Windows also rejects reserved names, alternate
data streams, and trailing dots or spaces. Choose `hardLinks: 'allow'` only
when other names for the same file are acceptable. A change in link count
invalidates the snapshot under either policy.

`maxBytes` is required. Set `expectedByteLength` to require an exact length.
Both accept nonnegative safe integers. The allocation follows the observed
file size, with a separate one-byte growth probe. Keep the limit within your
process memory budget. Optional `deadlineMilliseconds` is an absolute value on
the current process's `performance.now()` clock. It and `signal` also apply to
`verify()`. Cancellation waits for in-flight filesystem operations and closure.

## Ownership and failures

The caller owns the mutable `bytes` and receives the resolved `canonicalPath`.
The handle closes before success. `verify()` checks the path and metadata
without rereading content or checking edits to your byte array. Coordinate
writers and control the root and its ancestors. Metadata checks cannot ensure
atomicity or protect against a hostile process that replaces path components.

Catch `FileSnapshotError` and inspect `code`. If close fails, the code is
`CLOSURE_UNCONFIRMED` and `operationFailure` preserves any earlier failure code.
See the [full contract and error codes](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/artifacts/file-snapshot.md).

Licensed under Apache-2.0.
