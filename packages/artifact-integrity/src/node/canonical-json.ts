import { canonicalJsonBytes } from '@openge/forge-deterministic-json';
import type { ArtifactIntegrity } from '../contracts.js';
import { calculateBytesIntegritySync, verifyBytesIntegritySync } from './bytes-integrity.js';

export const calculateCanonicalJsonIntegritySync = (value: unknown): ArtifactIntegrity =>
  calculateBytesIntegritySync(canonicalJsonBytes(value));

export const verifyCanonicalJsonIntegritySync = (value: unknown, expected: ArtifactIntegrity): ArtifactIntegrity =>
  verifyBytesIntegritySync(canonicalJsonBytes(value), expected);
