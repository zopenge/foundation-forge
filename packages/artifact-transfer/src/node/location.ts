import { isAbsolute, resolve } from 'node:path';
import { validateArtifactPath } from '@openge/forge-generated-artifacts';
import { ArtifactTransferError } from '../contracts.js';

export interface NodeArtifactLocation {
  readonly rootDirectory: string;
  readonly path: string;
}

export function artifactLocation(options: NodeArtifactLocation) {
  const { rootDirectory, path } = options;
  if (typeof rootDirectory !== 'string' || !isAbsolute(rootDirectory)) throw new ArtifactTransferError('INVALID_OPTIONS');
  try { return { rootDirectory: resolve(rootDirectory), path: validateArtifactPath(path) }; }
  catch { throw new ArtifactTransferError('INVALID_OPTIONS'); }
}
