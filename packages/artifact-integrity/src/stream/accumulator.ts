import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { asArtifactByteView } from '../byte-view.js';
import { artifactIntegrityErrorCodes as codes, type ArtifactIntegrity } from '../contracts.js';
import { assertIntegrityMatches, normalizeIntegrityExpectation } from '../digest.js';
import { ArtifactIntegrityError } from '../errors.js';

export interface ArtifactIntegrityAccumulator {
  update(chunk: Uint8Array): void;
  finish(): ArtifactIntegrity;
}

export function createArtifactIntegrityAccumulator(expected?: ArtifactIntegrity): ArtifactIntegrityAccumulator {
  const expectation = expected === undefined ? undefined : normalizeIntegrityExpectation(expected);
  const hash = sha256.create();
  let byteLength = 0;
  let result: ArtifactIntegrity | undefined;
  return {
    update(chunk) {
      if (result) throw new ArtifactIntegrityError(codes.accumulatorClosed);
      const bytes = asArtifactByteView(chunk);
      if (bytes.byteLength > Number.MAX_SAFE_INTEGER - byteLength) throw new ArtifactIntegrityError(codes.byteLengthOverflow);
      hash.update(bytes);
      byteLength += bytes.byteLength;
    },
    finish() {
      result ??= Object.freeze({ byteLength, sha256: bytesToHex(hash.digest()) });
      if (expectation) assertIntegrityMatches(result, expectation);
      return result;
    },
  };
}
