import { repositoryFilesErrorCodes, type RepositoryTreeChange, type RepositoryTreeEntry } from './contracts.js';
import { RepositoryFilesError } from './errors.js';
import { compareRepositoryPaths } from './paths.js';

const invalidRecord = () => new RepositoryFilesError(repositoryFilesErrorCodes.invalidGitOutput, { command: 'diff-tree' });

const parseEntry = (mode: string | undefined, id: string | undefined, width: number): RepositoryTreeEntry | null => {
  if (id?.length !== width || !/^[0-9a-f]+$/u.test(id)) throw invalidRecord();
  if (/^0+$/u.test(id)) {
    if (mode === '000000') return null;
    throw invalidRecord();
  }
  switch (mode) {
    case '100644':
    case '100755':
    case '120000':
      return { mode, type: 'blob', id };
    case '160000':
      return { mode, type: 'commit', id };
    default:
      throw invalidRecord();
  }
};

const parseChange = (header: string, path: string, width: number): RepositoryTreeChange => {
  if (!header.startsWith(':') || !path) throw invalidRecord();
  const [oldMode, newMode, oldId, newId, status, extra] = header.slice(1).split(' ');
  if (extra !== undefined) throw invalidRecord();
  const before = parseEntry(oldMode, oldId, width);
  const after = parseEntry(newMode, newId, width);
  if (status === 'A' && !before && after) return { path, status, before, after };
  if (status === 'D' && before && !after) return { path, status, before, after };
  if ((status === 'M' || status === 'T') && before && after) return { path, status, before, after };
  throw invalidRecord();
};

export const parseTreeDiff = (output: string, width: number): readonly RepositoryTreeChange[] => {
  const changes: RepositoryTreeChange[] = [];
  let offset = 0;
  while (offset < output.length) {
    const separator = output.indexOf('\0', offset);
    if (separator === -1) throw invalidRecord();
    const end = output.indexOf('\0', separator + 1);
    if (end === -1) throw invalidRecord();
    // Git 路径里的反斜杠、制表符和换行均为文件名的一部分。
    changes.push(parseChange(output.slice(offset, separator), output.slice(separator + 1, end), width));
    offset = end + 1;
  }
  return changes.sort((left, right) => compareRepositoryPaths(left.path, right.path));
};
