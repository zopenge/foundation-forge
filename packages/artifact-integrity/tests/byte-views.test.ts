import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { calculateBytesIntegrity } from '../src/index.js';
import { calculateBytesIntegritySync } from '../src/node.js';

const expected = { byteLength: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };

test('accepts a Uint8Array created in a different realm at both entries', async () => {
  const foreign: Uint8Array = runInNewContext('Uint8Array.of(97, 98, 99)');
  expect(foreign instanceof Uint8Array).toBe(false);
  await expect(calculateBytesIntegrity(foreign)).resolves.toEqual(expected);
  expect(calculateBytesIntegritySync(foreign)).toEqual(expected);
});

test('reports the length of the hashed snapshot after the caller transfers its buffer', async () => {
  const bytes = Uint8Array.of(97, 98, 99);
  const pending = calculateBytesIntegrity(bytes);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  await expect(pending).resolves.toEqual(expected);
});

test('rejects lookalikes even when they present the Uint8Array tag or prototype', async () => {
  const forged = Object.defineProperty(new Uint16Array(1), Symbol.toStringTag, { value: 'Uint8Array' });
  for (const value of [forged, new Uint8ClampedArray(1), new DataView(new ArrayBuffer(1)), Object.create(Uint8Array.prototype)]) {
    await expect(Reflect.apply(calculateBytesIntegrity, undefined, [value])).rejects.toMatchObject({ code: 'INVALID_BYTES' });
    expect(() => Reflect.apply(calculateBytesIntegritySync, undefined, [value])).toThrowError(expect.objectContaining({ code: 'INVALID_BYTES' }));
  }
});
