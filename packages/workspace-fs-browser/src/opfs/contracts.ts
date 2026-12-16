import type { WorkspaceFs } from '@openge/forge-workspace-fs';

export interface OpfsFileInfo {
  readonly byteLength: number;
  readonly sha256: string;
}

export interface OpfsReadOptions {
  readonly offset?: number;
  readonly length?: number;
  readonly signal?: AbortSignal;
  readonly chunkBytes?: number;
}

export interface OpfsWriterOptions {
  readonly resume?: boolean;
  readonly signal?: AbortSignal;
}

export interface OpfsWriter {
  readonly byteLength: number;
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  checkpoint(signal?: AbortSignal): Promise<{ readonly byteLength: number }>;
  commit(expected?: OpfsFileInfo, signal?: AbortSignal): Promise<OpfsFileInfo>;
  abort(options?: { readonly keepPartial?: boolean }): Promise<void>;
}

export interface OpfsWorkspace extends WorkspaceFs {
  fileInfo(path: string, signal?: AbortSignal): Promise<OpfsFileInfo>;
  openRead(path: string, options?: OpfsReadOptions): AsyncIterable<Uint8Array>;
  readRange(path: string, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
  createWriter(path: string, options?: OpfsWriterOptions): Promise<OpfsWriter>;
}
