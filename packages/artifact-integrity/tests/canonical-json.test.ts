import { expect, test } from 'vitest';
import { calculateCanonicalJsonIntegrity, verifyCanonicalJsonIntegrity } from '../src/index.js';
import { calculateCanonicalJsonIntegritySync, verifyCanonicalJsonIntegritySync } from '../src/node.js';

const input = { '2': 'x', '10': '\u03b2' };
const expected = { byteLength: 19, sha256: 'fbfa915dce3aff23aea6a6c25277f48d95f21741fc0f2890b897acf3b1f9c038' };

test('uses the same canonical UTF-8 bytes and bare SHA-256 at both public entries', async () => {
  await expect(calculateCanonicalJsonIntegrity(input)).resolves.toEqual(expected);
  expect(calculateCanonicalJsonIntegritySync(input)).toEqual(expected);
  const uppercase = { ...expected, sha256: expected.sha256.toUpperCase() };
  await expect(verifyCanonicalJsonIntegrity(input, uppercase)).resolves.toEqual(expected);
  expect(verifyCanonicalJsonIntegritySync(input, uppercase)).toEqual(expected);
});

test.each([
  [{ ...expected, byteLength: 18 }, 'INTEGRITY_MISMATCH'],
  [{ ...expected, sha256: '0'.repeat(64) }, 'INTEGRITY_MISMATCH'],
  [{ ...expected, byteLength: -1 }, 'INVALID_EXPECTATION'],
])('checks the supplied integrity expectation', async (expectation, code) => {
  await expect(verifyCanonicalJsonIntegrity(input, expectation)).rejects.toMatchObject({ code });
  expect(() => verifyCanonicalJsonIntegritySync(input, expectation)).toThrowError(expect.objectContaining({ code }));
});

test('preserves canonical validation errors and the async rejection contract', async () => {
  const invalid = ['\ud800'];
  const error = { code: 'INVALID_UNICODE', path: '$[0]' };
  await expect(calculateCanonicalJsonIntegrity(invalid)).rejects.toMatchObject(error);
  await expect(verifyCanonicalJsonIntegrity(invalid, expected)).rejects.toMatchObject(error);
  expect(() => calculateCanonicalJsonIntegritySync(invalid)).toThrowError(expect.objectContaining(error));
  expect(() => verifyCanonicalJsonIntegritySync(invalid, expected)).toThrowError(expect.objectContaining(error));
});
