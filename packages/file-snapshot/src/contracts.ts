export interface FileSnapshotOptions {
  readonly rootDirectory: string;
  readonly path: string;
  readonly maxBytes: number;
  readonly expectedByteLength?: number;
  readonly hardLinks: 'allow' | 'reject';
  readonly signal?: AbortSignal;
  /** 与当前进程 performance.now() 使用同一时间原点的绝对截止时刻，单位为毫秒。 */
  readonly deadlineMilliseconds?: number;
}

export interface FileSnapshot {
  /** 字节归调用方所有。修改此数组不写回源文件。 */
  readonly bytes: Uint8Array;
  readonly canonicalPath: string;
  /** 复核原路径及文件身份，不重新读取内容。 */
  verify(): Promise<void>;
}
