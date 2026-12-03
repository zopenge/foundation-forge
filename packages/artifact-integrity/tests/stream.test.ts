import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { asArtifactByteView, createArtifactIntegrityAccumulator } from '../src/stream.js';

const abc = { byteLength: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
const empty = { byteLength: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' };

test('accumulates SHA-256 over the actual subviews and finalizes exactly once', () => {
  const stream = createArtifactIntegrityAccumulator({ ...abc, sha256: abc.sha256.toUpperCase() });
  const a = Uint8Array.of(0, 97, 0);
  stream.update(a.subarray(1, 2));
  a.fill(0);
  stream.update(Uint8Array.of(98, 99));
  expect(stream.finish()).toEqual(abc);
  expect(stream.finish()).toEqual(abc);
  expect(() => stream.update(a)).toThrowError(expect.objectContaining({ code: 'ACCUMULATOR_CLOSED' }));
  expect(createArtifactIntegrityAccumulator().finish()).toEqual(empty);
});

test('freezes the expectation at creation and verifies both digest and byte count', () => {
  const mutable = { ...abc };
  const stream = createArtifactIntegrityAccumulator(mutable);
  mutable.sha256 = empty.sha256;
  mutable.byteLength = 0;
  stream.update(Uint8Array.of(97, 98, 99));
  expect(stream.finish()).toEqual(abc);
  for (const mismatch of [{ ...empty, byteLength: 1 }, { ...empty, sha256: abc.sha256 }]) {
    expect(() => createArtifactIntegrityAccumulator(mismatch).finish()).toThrowError(expect.objectContaining({ code: 'INTEGRITY_MISMATCH' }));
  }
  expect(() => createArtifactIntegrityAccumulator({ ...abc, byteLength: -1 })).toThrowError(expect.objectContaining({ code: 'INVALID_EXPECTATION' }));
});

test('reads real byte bounds across realms even with shadowed JavaScript properties', () => {
  const foreign: Uint8Array = runInNewContext('Uint8Array.of(0, 97, 98, 99, 0).subarray(1, 4)');
  Object.defineProperties(foreign, { byteLength: { value: 1 }, byteOffset: { value: 0 }, length: { value: 1 } });
  const view = asArtifactByteView(foreign);
  expect(view).toEqual(Uint8Array.of(97, 98, 99));
  const stream = createArtifactIntegrityAccumulator();
  stream.update(foreign);
  expect(stream.finish()).toEqual(abc);
  expect(() => asArtifactByteView(new Uint8ClampedArray(2))).toThrowError(expect.objectContaining({ code: 'INVALID_BYTES' }));
});
