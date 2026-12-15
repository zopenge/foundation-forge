# @openge/forge-private-directory

Create a private directory under a trusted parent, or inspect one without changing it. This Node.js ESM package supports Windows x64 on fixed NTFS volumes and Linux. It requires Node.js 22.14 or later.

```sh
pnpm add @openge/forge-private-directory
```

Choose the platform explicitly. On Linux, use `createLinuxPrivateDirectory()` in place of the Windows factory.

```ts
import { createWindowsNtfsPrivateDirectory } from '@openge/forge-private-directory';

export async function prepare(parent: string) {
  const access = await createWindowsNtfsPrivateDirectory();
  const input = { rootDirectory: parent, name: 'local', files: ['record'] };
  const directory = await access.ensure(input);
  await directory.verify();
  return directory.path;
}
```

- `ensure(options)` creates only a missing leaf. `verify(options)` is read-only and requires the directory to exist. Neither operation changes existing permissions.
- Provide an absolute, canonical parent and a single portable filename. The optional `files` list accepts up to 4,096 direct filenames. Missing files are allowed. Existing entries must be regular files with one hard link. Links and directory junctions are rejected.
- Each result has `path`, `created` and `verify(signal?)`. Rechecking covers the parent, the directory and named files. It detects identity changes and checks current access. It does not hash file content.
- On Windows a new protected DACL grants full control to the current process user, SYSTEM and local Administrators. Existing owners and allow entries must belong to this set. A directory must grant the user inheritable access to files and subdirectories. The verifier rejects other ACE types.
- On Linux the owner must match the effective user and group and other permission bits must be clear. Create files with mode `0600` and check them after creation.
- Keep the parent and its ancestors under trusted control, including during rechecks. Coordinate writers. An inspection cannot prevent later changes, isolate callers running under the same identity, or guarantee durability. Other children are outside the inspection.
- An optional `AbortSignal` stops further work between file operations. A failure after creation can leave the new directory in place. Inspect it before deciding how to recover.

Catch `PrivateDirectoryError` and inspect its `code`. A `CLOSURE_UNCONFIRMED` result can carry the earlier failure in `operationFailure`. Errors omit raw paths and system messages.

See the [package guide](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/artifacts/private-directory.md) for the access rules and error codes.
