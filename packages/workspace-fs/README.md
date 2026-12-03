# `@openge/forge-workspace-fs`

Asynchronous file operations and lifecycle management for explicitly selected workspace providers. Each workspace exposes a virtual root, a capability descriptor, and a single Promise-based file API.

```js
import { createMemoryWorkspace } from '@openge/forge-workspace-fs/memory';

const workspace = createMemoryWorkspace({ maxBytes: 1024 * 1024 });
await workspace.init();
try {
  await workspace.promises.writeFile('/notes.txt', 'hello');
  const text = await workspace.promises.readFile('/notes.txt', 'utf8');
} finally {
  await workspace.dispose();
}
```

See the [workspace filesystem guide](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/workspace-tooling/workspace-fs.md) for the path contract, Node and browser providers, limits, and lifecycle.

Licensed under Apache-2.0 with upstream MIT notices in `NOTICE` and `LICENSE-MIT`.
