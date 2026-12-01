# `@openge/forge-generated-artifacts`

Explicit generated-artifact plans, deterministic comparison, and safe Node.js publication.
Use `validateArtifactPath(path)` from the root entry to apply the same portable
filename rules to a single relative path in Node.js or the browser.

The `/node` entry also provides explicitly selected Linux x64 and Windows x64 local
NTFS durable filesystems. `ensureDirectory` synchronizes new directory chains;
`publishBytes` supports exclusive publication or atomic replacement and acknowledges
only after content, published metadata, directory flushes and owned-handle closure.
These are OS/filesystem guarantees, conditional on storage honoring flush requests.
They do not provide a database transaction or protection against hostile ancestor
replacement. The existing `publishGeneratedArtifacts` API retains its original
atomic-publication contract.

Both factories return a `DurableArtifactStagingFilesystem`. Use
`openStagedArtifact(root, stagedPath, { mode })` for large files. Await each
`write(chunk)` before submitting the next chunk. Call `seal()` to publish
the complete stage or `discard()` to release the private file. A later process
can call `promoteStagedArtifact(root, stagedPath, targetPath, { mode })` to move
the sealed file across directories on the same filesystem. An occupied
exclusive destination leaves the sealed stage available for recovery.

Complete usage, public entrypoints, examples, publication semantics, and safety boundaries are maintained in the [中文使用文档](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/artifacts/generated-artifacts.md).

For repository-wide capability discovery, see the [Foundation Forge documentation](https://github.com/zopenge/foundation-forge/blob/main/docs/README.md).

Licensed under the Apache License 2.0.
