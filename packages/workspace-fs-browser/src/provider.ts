import { WorkspaceBase, WorkspaceError } from '@openge/forge-workspace-fs';
import { openWorkspaceDatabase } from './database.js';
import { workspaceFiles } from './files.js';

export interface BrowserWorkspaceOptions {
  readonly name: string;
  readonly maxListEntries?: number;
  readonly maxListNameBytes?: number;
}

export function createBrowserWorkspace(options: BrowserWorkspaceOptions): WorkspaceBase {
  if (typeof options?.name !== 'string' || !options.name.trim()) throw new WorkspaceError('INVALID_OPTIONS');
  const name = options.name;
  const maxListEntries = options.maxListEntries === undefined ? 4096 : options.maxListEntries;
  const maxListNameBytes = options.maxListNameBytes === undefined ? 1024 * 1024 : options.maxListNameBytes;
  if (!Number.isSafeInteger(maxListEntries) || maxListEntries < 0 || !Number.isSafeInteger(maxListNameBytes) || maxListNameBytes < 0) {
    throw new WorkspaceError('INVALID_OPTIONS');
  }
  const limits = { maxListEntries, maxListNameBytes };
  return new WorkspaceBase({ synchronous: false, persistence: 'persistent', maxFileBytes: null, quotaBytes: null, ...limits },
    async () => workspaceFiles(await openWorkspaceDatabase(name), limits));
}
