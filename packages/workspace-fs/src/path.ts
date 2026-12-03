import { validatePortableFilePath } from '@openge/forge-path-safety';
import { WorkspaceError } from './contracts.js';

export function normalizeWorkspacePath(path: string): string {
  if (path === '/') return '/';
  if (typeof path !== 'string') throw new WorkspaceError('INVALID_PATH');
  const relative = path.startsWith('/') ? path.slice(1) : path;
  try { validatePortableFilePath(relative); }
  catch { throw new WorkspaceError('INVALID_PATH'); }
  return '/' + relative;
}
