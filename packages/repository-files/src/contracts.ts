export const repositoryFilesErrorCodes = {
  ancestryUnknown: 'ANCESTRY_UNKNOWN',
  gitCommandFailed: 'GIT_COMMAND_FAILED',
  gitOutputLimitExceeded: 'GIT_OUTPUT_LIMIT_EXCEEDED',
  gitUnavailable: 'GIT_UNAVAILABLE',
  invalidGitObject: 'INVALID_GIT_OBJECT',
  invalidGitOutput: 'INVALID_GIT_OUTPUT',
  invalidOutputLimit: 'INVALID_OUTPUT_LIMIT',
  invalidPath: 'INVALID_PATH',
  operationAborted: 'OPERATION_ABORTED',
  repositoryNotFound: 'REPOSITORY_NOT_FOUND',
} as const;

export type RepositoryFilesErrorCode = typeof repositoryFilesErrorCodes[keyof typeof repositoryFilesErrorCodes];

export interface RepositoryFilesOptions {
  readonly cwd?: string;
  /** git 保留 UTF-8 文件名中的字面反斜杠，默认使用规范化分隔符。 */
  readonly pathFormat?: 'normalized' | 'git';
  readonly recurseSubmodules?: boolean;
  readonly signal?: AbortSignal;
}

export interface ChangedRepositoryFilesOptions {
  readonly cwd?: string;
  readonly includeDeleted?: boolean;
  readonly signal?: AbortSignal;
}

export interface RepositoryPathFilterOptions {
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}

export interface RepositoryOperationOptions {
  readonly signal?: AbortSignal;
}

export interface RepositoryTreeDiffOptions extends RepositoryOperationOptions {
  readonly cwd?: string;
  readonly baseCommit: string;
  readonly target: { readonly type: 'commit' | 'tree'; readonly id: string };
  readonly maxOutputBytes?: number;
}

export interface RepositoryCommitAncestryOptions extends RepositoryOperationOptions {
  readonly cwd?: string;
  readonly ancestorCommit: string;
  readonly descendantCommit: string;
}

export type RepositoryTreeEntry =
  | { readonly mode: '100644' | '100755' | '120000'; readonly type: 'blob'; readonly id: string }
  | { readonly mode: '160000'; readonly type: 'commit'; readonly id: string };

export type RepositoryTreeChange = { readonly path: string } & (
  | { readonly status: 'A'; readonly before: null; readonly after: RepositoryTreeEntry }
  | { readonly status: 'D'; readonly before: RepositoryTreeEntry; readonly after: null }
  | { readonly status: 'M' | 'T'; readonly before: RepositoryTreeEntry; readonly after: RepositoryTreeEntry }
);
