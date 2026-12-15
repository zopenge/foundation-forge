export interface PrivateDirectoryOptions {
  /** Caller-owned existing absolute parent, including a trusted ancestor chain. */
  readonly rootDirectory: string;
  /** A single portable filename. */
  readonly name: string;
  /** Existing direct children to check. Absent files are allowed. */
  readonly files?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface PrivateDirectorySnapshot {
  readonly path: string;
  readonly created: boolean;
  /** Recheck the original parent, directory and existing file identities plus current access. */
  verify(signal?: AbortSignal): Promise<void>;
}

export interface PrivateDirectory {
  ensure(options: PrivateDirectoryOptions): Promise<PrivateDirectorySnapshot>;
  verify(options: PrivateDirectoryOptions): Promise<PrivateDirectorySnapshot>;
}
