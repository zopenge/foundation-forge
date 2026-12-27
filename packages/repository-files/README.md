# `@openge/forge-repository-files`

Deterministic read-only Git repository file discovery for Node.js tooling.

`listRepositoryFiles({ pathFormat: 'git' })` preserves literal backslashes in Git file names and rejects invalid UTF-8. Use this mode when matching file identities. The default `normalized` mode converts backslashes to slashes. Both modes return sorted, unique paths for tracked files (including those missing from the working tree) and untracked, non-ignored files.

Use `listChangedRepositoryFiles` for the current checkout. For a reproducible comparison, pass full Git object IDs to `diffRepositoryTrees`. The base must be a commit. The target can be another commit or a tree already written by the caller.

```ts
import { diffRepositoryTrees, isRepositoryCommitAncestor } from '@openge/forge-repository-files';

declare const baseCommit: string, nextCommit: string, treeId: string;
const changes = await diffRepositoryTrees({ baseCommit, target: { type: 'commit', id: nextCommit } });
const saved = await diffRepositoryTrees({ baseCommit, target: { type: 'tree', id: treeId } });
const reachable = await isRepositoryCommitAncestor({ ancestorCommit: baseCommit, descendantCommit: nextCommit });
```

Each change retains the repository-relative UTF-8 path, the raw Git status (`A`, `D`, `M` or `T`), and `before` and `after` entries with mode, object type and ID. Missing sides are `null`. A rename appears as a deletion and an addition. The diff ignores later index and worktree edits. It returns `[]` for equal trees and rejects on incomplete or invalid output. `maxOutputBytes` can lower the 16 MiB limit on each diff output stream.

Ancestry accepts commits only. A confirmed negative returns `false`. A negative in shallow history rejects with `ANCESTRY_UNKNOWN`. Callers decide how to handle unavailable objects, command failures and uncertain ancestry.

Cancellation waits for the Git child process and its streams to close before the operation rejects, so callers can safely clean up their operation-owned resources afterward.

Complete usage, examples, path behavior, and repository boundaries are maintained in the [中文使用文档](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/repository-tooling/repository-files.md).

For repository-wide capability discovery, see the [Foundation Forge documentation](https://github.com/zopenge/foundation-forge/blob/main/docs/README.md).

Licensed under the Apache License 2.0.
