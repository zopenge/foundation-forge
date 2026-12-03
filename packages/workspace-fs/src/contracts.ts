export type WorkspacePath = string;
export type WorkspaceEncoding = 'utf8' | 'utf-8';
export type WorkspaceEntryKind = 'file' | 'directory';
export type WorkspaceState = 'idle' | 'initializing' | 'ready' | 'disposing' | 'cleanup-failed';
export interface WorkspaceCapabilities {
  readonly label?: string;
  readonly synchronous: false;
  readonly persistence: 'memory' | 'persistent';
  readonly maxFileBytes: number | null;
  readonly quotaBytes: number | null;
  readonly maxListEntries?: number;
  readonly maxListNameBytes?: number;
}
export interface WorkspaceStat {
  readonly kind: WorkspaceEntryKind;
  isFile(): boolean;
  isDirectory(): boolean;
}
export interface WorkspaceDirent extends WorkspaceStat { readonly name: string }
export interface WorkspaceReaddirOptions { readonly withFileTypes?: boolean }
export interface WorkspaceFsPromises {
  readFile(path: WorkspacePath): Promise<Uint8Array>;
  readFile(path: WorkspacePath, encoding: WorkspaceEncoding): Promise<string>;
  writeFile(path: WorkspacePath, input: Uint8Array | string, encoding?: WorkspaceEncoding): Promise<void>;
  mkdir(path: WorkspacePath, options?: { readonly recursive?: boolean }): Promise<void>;
  rm(path: WorkspacePath, options?: { readonly recursive?: boolean; readonly force?: boolean }): Promise<void>;
  stat(path: WorkspacePath): Promise<WorkspaceStat>;
  readdir(path: WorkspacePath, options?: { readonly withFileTypes?: false }): Promise<string[]>;
  readdir(path: WorkspacePath, options: { readonly withFileTypes: true }): Promise<WorkspaceDirent[]>;
  readdir(path: WorkspacePath, options: WorkspaceReaddirOptions): Promise<string[] | WorkspaceDirent[]>;
}
export interface WorkspaceFs {
  readonly state: WorkspaceState;
  readonly capabilities: WorkspaceCapabilities;
  readonly promises: WorkspaceFsPromises;
  init(): Promise<void>;
  dispose(): Promise<void>;
}
/** 后端接收已校验的虚拟绝对路径。成功的读取返回调用方独占的字节数组。 */
export interface WorkspaceBackend {
  read(path: WorkspacePath): Promise<Uint8Array>;
  write(path: WorkspacePath, bytes: Uint8Array): Promise<void>;
  mkdir(path: WorkspacePath, recursive: boolean): Promise<void>;
  remove(path: WorkspacePath, recursive: boolean, force: boolean): Promise<void>;
  stat(path: WorkspacePath): Promise<WorkspaceEntryKind>;
  list(path: WorkspacePath): Promise<ReadonlyArray<{ readonly name: string; readonly kind: WorkspaceEntryKind }>>;
  close(): Promise<void>;
}
export type WorkspaceErrorCode =
  | 'INVALID_PATH' | 'INVALID_OPTIONS' | 'UNSAFE_PATH' | 'NOT_FOUND' | 'ALREADY_EXISTS'
  | 'IS_DIRECTORY' | 'NOT_DIRECTORY' | 'DIRECTORY_NOT_EMPTY' | 'FILE_TOO_LARGE' | 'QUOTA_EXCEEDED'
  | 'IO_FAILED' | 'STORAGE_UNAVAILABLE' | 'LOCK_UNAVAILABLE' | 'WORKSPACE_STALE' | 'CORRUPT_DATA' | 'METADATA_LIMIT'
  | 'WORKSPACE_NOT_READY' | 'WORKSPACE_DISPOSING' | 'WORKSPACE_CLEANUP_FAILED';
export class WorkspaceError extends Error {
  constructor(readonly code: WorkspaceErrorCode) { super(code); this.name = 'WorkspaceError'; }
}
