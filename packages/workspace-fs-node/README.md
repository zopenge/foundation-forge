# `@openge/forge-workspace-fs-node`

Use an existing local directory as a persistent workspace with the asynchronous
file API from `@openge/forge-workspace-fs`.

```ts
import { createNodeWorkspace } from '@openge/forge-workspace-fs-node';

const rootDirectory = process.argv[2];
if (!rootDirectory) throw new Error('ROOT_REQUIRED');
const workspace = createNodeWorkspace({ rootDirectory });
await workspace.init();
try {
  await workspace.promises.mkdir('/notes', { recursive: true });
  await workspace.promises.writeFile('/notes/first.txt', 'hello');
  const text = await workspace.promises.readFile('/notes/first.txt', 'utf8');
  console.log(text);
} finally {
  await workspace.dispose();
}
```

The factory requires an absolute directory path. Initialization checks the root
and its ancestors. File operations use virtual paths under `/` and report
structured `WorkspaceError` codes. Disposing drains operations and leaves files
available to a later workspace. The disk provider sets no package-level byte
quota. Operating-system permissions and free disk space still apply.

Writes replace the destination atomically using a private name in the same
directory. Reads of a hard link access its shared contents. Replacing that name
leaves its other names pointing to the old contents. A temporary name can be
visible during a write and can survive a process crash. An acknowledged write
provides the operating system's ordinary file-write and rename semantics.

The provider checks visible symbolic links, junctions and special file types.
Recursive removal checks the entire subtree before deleting entries and checks
their identities again before removal. Use a directory tree whose entries and
ancestors are controlled by the caller. Node's path-based filesystem operations
leave a race between checking a path and performing the next system call.
Concurrent external changes or I/O failures can interrupt a recursive removal
after some entries have been removed.

For an in-memory workspace, import `createMemoryWorkspace` from
`@openge/forge-workspace-fs-node/memory`. The disk entry is available in Node.js.
The memory entry can also be imported under the browser condition.

Licensed under the Apache License 2.0. See `NOTICE` and `LICENSE-MIT` for
attribution.
