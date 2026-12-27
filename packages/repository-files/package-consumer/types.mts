import {
  diffRepositoryTrees,
  isRepositoryCommitAncestor,
  listRepositoryFiles,
  type RepositoryCommitAncestryOptions,
  type RepositoryTreeChange,
  type RepositoryTreeDiffOptions,
  type RepositoryTreeEntry,
} from '@openge/forge-repository-files';

declare const baseCommit: string, next: string, tree: string, signal: AbortSignal;
export const names: readonly string[] = await listRepositoryFiles({ pathFormat: 'git', signal });
const options: RepositoryTreeDiffOptions = { baseCommit, target: { type: 'tree', id: tree }, maxOutputBytes: 1024, signal };
const changes: readonly RepositoryTreeChange[] = await diffRepositoryTrees(options);
await diffRepositoryTrees({ baseCommit, target: { type: 'commit', id: next } });
const ancestry: RepositoryCommitAncestryOptions = { ancestorCommit: baseCommit, descendantCommit: next, signal };
export const ancestor: boolean = await isRepositoryCommitAncestor(ancestry);

export function entry(change: RepositoryTreeChange): RepositoryTreeEntry {
  if (change.status === 'D') return change.before;
  return change.after;
}
export const modes: ('100644' | '100755' | '120000' | '160000')[] = changes.map(change => entry(change).mode);
