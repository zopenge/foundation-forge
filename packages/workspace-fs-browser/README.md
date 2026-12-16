# @openge/forge-workspace-fs-browser

Promise-based file and directory operations for secure browser contexts with IndexedDB, Web Locks and Web Crypto. Choose the root entry for IndexedDB or the `/opfs` entry for files in the origin private file system. Both support windows and dedicated workers. Each provider has its own namespace.

## IndexedDB

```js
import { createBrowserWorkspace } from '@openge/forge-workspace-fs-browser';

const workspace = createBrowserWorkspace({ name: 'documents' });
await workspace.init();
try {
  await workspace.promises.mkdir('/notes', { recursive: true });
  await workspace.promises.writeFile('/notes/first.txt', 'Hello');
  const text = await workspace.promises.readFile('/notes/first.txt', 'utf8');
} finally {
  await workspace.dispose();
}
```

The required `name` identifies a workspace within the browser's storage partition. Instances in different tabs share data when their origin, partition and name match. Opening a new name creates a database in this provider's versioned namespace. Closing a workspace releases its connection. Site-data deletion or browser eviction can clear the database.

The provider commits file bytes and their metadata in one IndexedDB transaction. Directory listings use the index for the requested parent. Reads verify the stored byte length and SHA-256 digest. A version change closes the active connection and causes subsequent operations to report `WORKSPACE_STALE`.

Each `readdir` call accepts up to 4,096 direct children and 1 MiB of combined UTF-8 child names by default. Set `maxListEntries` and `maxListNameBytes` on the workspace to choose other nonnegative safe-integer limits. Both values appear in `capabilities`. A listing that exceeds either limit rejects with `METADATA_LIMIT`, including when a different instance created the directory. Individual files remain accessible by path.

Missing storage and Web Lock capabilities report `STORAGE_UNAVAILABLE` and `LOCK_UNAVAILABLE` respectively. Browser-reported quota failures use `QUOTA_EXCEEDED`, and invalid stored data uses `CORRUPT_DATA`. The runtime determines available space and file limits, so `capabilities.quotaBytes` and `capabilities.maxFileBytes` are `null`.

For an explicitly in-memory workspace, import `createMemoryWorkspace` from `@openge/forge-workspace-fs-browser/memory`.

## OPFS

Use `createOpfsWorkspace` where `navigator.storage.getDirectory()` and writable file handles are available. This implementation stores immutable blocks in OPFS. IndexedDB holds virtual paths, SHA-256 values, checkpoints and revision pointers. Uncommitted bytes stay invisible to readers. Site-data deletion and browser eviction apply to both stores.

```js
import { createOpfsWorkspace } from '@openge/forge-workspace-fs-browser/opfs';

const workspace = createOpfsWorkspace({ name: 'drawings' });
await workspace.init();
try {
  await workspace.promises.mkdir('/layers', { recursive: true });
  const writer = await workspace.createWriter('/layers/first', { resume: true });
  try {
    // Start at writer.byteLength for the same source after a restart.
    const source = Uint8Array.of(1, 2, 3, 4, 5);
    await writer.write(source.subarray(writer.byteLength));
    await writer.checkpoint();
    await writer.commit({
      byteLength: 5,
      sha256: '74f81fe167d99b4cb41d6d0ccda82278caee9f3e2f25d5e5a3936ff3dcec60d0',
    });
  } finally { await writer.abort({ keepPartial: true }); }
  const middle = await workspace.readRange('/layers/first', 1, 3);
  for await (const chunk of workspace.openRead('/layers/first')) console.log(chunk.length);
} finally { await workspace.dispose(); }
```

- Await one writer operation at a time. `write(bytes, signal?)` snapshots at most 8 MiB per call. `checkpoint(signal?)` seals buffered data and returns the durable `byteLength`. A file permits up to 65,536 blocks of at most 1 MiB each. Frequent checkpoints can lower the effective 64 GiB limit. Browser quota and memory can impose smaller limits.
- `commit(expected?, signal?)` verifies stored blocks, checks any supplied byte count and lowercase SHA-256 hex digest, then publishes the revision in one metadata transaction. It returns the verified pair. Use a trusted expectation to identify external data. `fileInfo(path, signal?)` returns the recorded pair without reading bytes.
- `openRead(path, { offset, length, chunkBytes, signal })` verifies every touched block before yielding up to `chunkBytes` bytes at a time (default 64 KiB, maximum 1 MiB). All options are optional. Full reads also verify the complete digest at the end. Ranges use a zero-based offset and exact length in bytes. `readRange(path, offset, length, signal?)` allocates the requested result. A concurrent replacement can interrupt a stream. Reopen it to read the current revision.
- A writer holds an exclusive Web Lock on its path. Conflicting writes or subtree removals report `LOCK_UNAVAILABLE`. Parallel writes to siblings are allowed. Cancellation via `AbortSignal` reports `AbortError` before publication. A durable commit wins over a late cancellation. Always await `abort()` in a `finally` block. It releases the lock and discards the draft without undoing a commit.
- `abort({ keepPartial: true })` and `workspace.dispose()` retain the last durable checkpoint. Opening a writer with `resume: true` verifies those blocks and trims unfinished bytes, including after worker termination. Opening without it drops any old draft. Use `promises.rm(path, { force: true })` to remove both committed and pending data.
- Unavailable or denied storage reports `STORAGE_UNAVAILABLE`, exhausted quota reports `QUOTA_EXCEEDED`, and failed integrity checks report `CORRUPT_DATA`. The provider never switches storage automatically. A failed reclamation after publication can report `WORKSPACE_CLEANUP_FAILED`. Inspect `fileInfo` before retrying. Reopening retries retired block cleanup.
