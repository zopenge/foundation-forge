export interface DurableArtifactPublicationOptions {
  readonly mode: 'exclusive' | 'replace';
}

/** 根目录及其祖先命名空间由调用方控制，根目录本身须已持久存在。 */
export interface DurableArtifactFilesystem {
  ensureDirectory(rootDirectory: string, relativePath?: string): Promise<void>;
  publishBytes(rootDirectory: string, relativePath: string, content: Uint8Array, options: DurableArtifactPublicationOptions): Promise<void>;
}

/** 每次等待一块写完再写下一块。首次收尾会等待已经接收的写入。 */
export interface DurableStagedArtifact {
  write(chunk: Uint8Array): Promise<void>;
  seal(): Promise<void>;
  discard(): Promise<void>;
}

export interface DurableArtifactStagingFilesystem extends DurableArtifactFilesystem {
  openStagedArtifact(rootDirectory: string, stagedPath: string, options: DurableArtifactPublicationOptions): Promise<DurableStagedArtifact>;
  promoteStagedArtifact(rootDirectory: string, stagedPath: string, targetPath: string, options: DurableArtifactPublicationOptions): Promise<void>;
}
