# @openge/forge-workspace-fs-browser

An IndexedDB-backed workspace with promise-based file and directory operations. Use it in a secure browser context that provides IndexedDB, Web Locks and Web Crypto.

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
