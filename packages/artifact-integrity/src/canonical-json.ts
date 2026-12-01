import { canonicalJsonBytes } from '@openge/forge-deterministic-json';
import { calculateBytesIntegrity, verifyBytesIntegrity } from './bytes.js';
import type { ArtifactIntegrity } from './contracts.js';

export const calculateCanonicalJsonIntegrity = async (value: unknown): Promise<ArtifactIntegrity> =>
  calculateBytesIntegrity(canonicalJsonBytes(value));

export const verifyCanonicalJsonIntegrity = async (value: unknown, expected: ArtifactIntegrity): Promise<ArtifactIntegrity> =>
  verifyBytesIntegrity(canonicalJsonBytes(value), expected);
