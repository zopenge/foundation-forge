import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import { canonicalJsonBytes, stringifyCanonicalJson } from '../src/index.js';

const legacy: typeof import('canonicalize').default = createRequire(import.meta.url)('canonicalize');

test('matches canonicalize 2.1.0 byte for byte on supported historical JSON values', () => {
  const values: unknown[] = [
    null, false, true, -0, Number.MIN_VALUE, Number.MAX_VALUE, 0.000001, 1e-7,
    '\u0000\u001f\b\f\r\n\t"\\/\u2028\u2029', 'e\u0301\u00e9',
    JSON.parse('{"__proto__":{"10":"x","2":"y"},"toJSON":false}'),
    Object.assign(Object.create(null), { '\ufb33': 1, '\ud83d\ude00': 2, '\u0080': 3 }),
    { '2': [{ '4294967294': 1, '11': null }, [], {}], '10': [false, [true]] },
  ];
  for (const value of values) {
    const text = legacy(value);
    expect(typeof text).toBe('string');
    expect(stringifyCanonicalJson(value)).toBe(text);
    expect(canonicalJsonBytes(value)).toEqual(new TextEncoder().encode(text));
  }
});

test('distinguishes historical JavaScript coercions from valid JCS input', () => {
  const value = { omitted: undefined, array: [undefined] };
  expect(legacy(value)).toBe('{"array":[null]}');
  expect(() => stringifyCanonicalJson(value)).toThrowError(expect.objectContaining({ code: 'INVALID_JSON_VALUE' }));
  expect(legacy('\ud800')).toBe('"\\ud800"');
  expect(() => stringifyCanonicalJson('\ud800')).toThrowError(expect.objectContaining({ code: 'INVALID_UNICODE' }));
});
