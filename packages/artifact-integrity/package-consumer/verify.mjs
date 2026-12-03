import assert from 'node:assert/strict';
import { TextEncoder } from 'node:util';

import { calculateBytesIntegrity, calculateCanonicalJsonIntegrity, verifyCanonicalJsonIntegrity } from '@openge/forge-artifact-integrity';
import { calculateBytesIntegritySync, calculateCanonicalJsonIntegritySync, verifyCanonicalJsonIntegritySync } from '@openge/forge-artifact-integrity/node';
import { createArtifactIntegrityAccumulator } from '@openge/forge-artifact-integrity/stream';

const bytes = new TextEncoder().encode('abc');
const accumulator = createArtifactIntegrityAccumulator(calculateBytesIntegritySync(bytes));
accumulator.update(bytes.subarray(0, 1));
accumulator.update(bytes.subarray(1));
assert.deepEqual(accumulator.finish(), calculateBytesIntegritySync(bytes));
if ((await calculateBytesIntegrity(bytes)).byteLength !== 3) {
  throw new Error('artifact integrity consumer smoke failed');
}
if (calculateBytesIntegritySync(bytes).byteLength !== 3) {
  throw new Error('synchronous artifact integrity consumer smoke failed');
}

const value = { '2': 'x', '10': '\u03b2' };
const expected = { byteLength: 19, sha256: 'fbfa915dce3aff23aea6a6c25277f48d95f21741fc0f2890b897acf3b1f9c038' };
assert.deepEqual(await calculateCanonicalJsonIntegrity(value), expected);
assert.deepEqual(await verifyCanonicalJsonIntegrity(value, expected), expected);
assert.deepEqual(calculateCanonicalJsonIntegritySync(value), expected);
assert.deepEqual(verifyCanonicalJsonIntegritySync(value, expected), expected);
