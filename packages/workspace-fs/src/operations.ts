import { WorkspaceError, type WorkspaceBackend, type WorkspaceDirent, type WorkspaceEncoding, type WorkspaceEntryKind,
  type WorkspaceFsPromises, type WorkspaceReaddirOptions, type WorkspaceStat } from './contracts.js';
import { normalizeWorkspacePath } from './path.js';
import { workspaceBytes } from './bytes.js';

type Invoke = <T>(run: (backend: WorkspaceBackend) => Promise<T>) => Promise<T>;
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

function checkEncoding(value?: WorkspaceEncoding) {
  if (value !== undefined && value !== 'utf8' && value !== 'utf-8') throw new WorkspaceError('INVALID_OPTIONS');
}
function metadata(kind: WorkspaceEntryKind): WorkspaceStat {
  return { kind, isFile: () => kind === 'file', isDirectory: () => kind === 'directory' };
}

export class WorkspaceOperations implements WorkspaceFsPromises {
  constructor(private readonly invoke: Invoke, private readonly maxFileBytes: number | null) {}

  readFile(path: string): Promise<Uint8Array>;
  readFile(path: string, encoding: WorkspaceEncoding): Promise<string>;
  readFile(path: string, encoding?: WorkspaceEncoding) {
    return this.invoke(async backend => {
      checkEncoding(encoding);
      const bytes = await backend.read(normalizeWorkspacePath(path));
      return encoding ? decoder.decode(bytes) : bytes;
    });
  }
  writeFile(path: string, input: Uint8Array | string, encoding?: WorkspaceEncoding) {
    return this.invoke(async backend => {
      checkEncoding(encoding);
      const normalized = normalizeWorkspacePath(path);
      if (normalized === '/') throw new WorkspaceError('IS_DIRECTORY');
      await backend.write(normalized, workspaceBytes(input, this.maxFileBytes));
    });
  }
  mkdir(path: string, options: { readonly recursive?: boolean } = {}) {
    return this.invoke(async backend => {
      const normalized = normalizeWorkspacePath(path);
      if (normalized !== '/') return backend.mkdir(normalized, options.recursive === true);
      if (!options.recursive) throw new WorkspaceError('ALREADY_EXISTS');
    });
  }
  rm(path: string, options: { readonly recursive?: boolean; readonly force?: boolean } = {}) {
    return this.invoke(async backend => {
      const normalized = normalizeWorkspacePath(path);
      if (normalized === '/') throw new WorkspaceError('INVALID_PATH');
      await backend.remove(normalized, options.recursive === true, options.force === true);
    });
  }
  stat(path: string) {
    return this.invoke(async backend => metadata(await backend.stat(normalizeWorkspacePath(path))));
  }
  readdir(path: string, options?: { readonly withFileTypes?: false }): Promise<string[]>;
  readdir(path: string, options: { readonly withFileTypes: true }): Promise<WorkspaceDirent[]>;
  readdir(path: string, options: WorkspaceReaddirOptions): Promise<string[] | WorkspaceDirent[]>;
  readdir(path: string, options: WorkspaceReaddirOptions = {}) {
    return this.invoke(async backend => {
      const entries = [...await backend.list(normalizeWorkspacePath(path))];
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return options.withFileTypes ? entries.map(e => ({ name: e.name, ...metadata(e.kind) })) : entries.map(e => e.name);
    });
  }
}
