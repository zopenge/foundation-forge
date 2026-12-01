import { type WorkspaceFs, type WorkspaceFsPromises } from '@openge/forge-workspace-fs';
import { createMemoryWorkspace } from '@openge/forge-workspace-fs/memory';

type Expect<T extends true> = T;
export type AsyncOnly = Expect<Extract<keyof WorkspaceFsPromises, `${string}Sync`> extends never ? true : false>;
const workspace: WorkspaceFs = createMemoryWorkspace();
await workspace.init();
const bytes: Uint8Array = await workspace.promises.readFile('file');
const text: string = await workspace.promises.readFile('file', 'utf8');
await workspace.promises.writeFile('bytes', bytes);
await workspace.promises.writeFile('text', text);
const names: string[] = await workspace.promises.readdir('/');
const entities = await workspace.promises.readdir('/', { withFileTypes: true });
export const files: string[] = names.concat(entities.filter(item => item.isFile()).map(item => item.name));
await workspace.dispose();
