import { expect, test, vi } from 'vitest';
import { canonicalJsonBytes, stringifyCanonicalJson, stringifyDeterministicJson } from '../src/index.js';

// RFC 8785 附录 B 表 1，按位还原 binary64，避免十进制字面量掩盖舍入边界。
const numbers = [
  ['0000000000000000', '0'],
  ['8000000000000000', '0'],
  ['0000000000000001', '5e-324'],
  ['8000000000000001', '-5e-324'],
  ['7fefffffffffffff', '1.7976931348623157e+308'],
  ['ffefffffffffffff', '-1.7976931348623157e+308'],
  ['4340000000000000', '9007199254740992'],
  ['c340000000000000', '-9007199254740992'],
  ['4430000000000000', '295147905179352830000'],
  ['44b52d02c7e14af5', '9.999999999999997e+22'],
  ['44b52d02c7e14af6', '1e+23'],
  ['44b52d02c7e14af7', '1.0000000000000001e+23'],
  ['444b1ae4d6e2ef4e', '999999999999999700000'],
  ['444b1ae4d6e2ef4f', '999999999999999900000'],
  ['444b1ae4d6e2ef50', '1e+21'],
  ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
  ['3eb0c6f7a0b5ed8d', '0.000001'],
  ['41b3de4355555553', '333333333.3333332'],
  ['41b3de4355555554', '333333333.33333325'],
  ['41b3de4355555555', '333333333.3333333'],
  ['41b3de4355555556', '333333333.3333334'],
  ['41b3de4355555557', '333333333.33333343'],
  ['becbf647612f3696', '-0.0000033333333333333333'],
  ['43143ff3c1cb0959', '1424953923781206.2'],
] as const;

test.each(numbers)('RFC 8785 number %s', (hex, expected) => {
  expect(stringifyCanonicalJson(Buffer.from(hex, 'hex').readDoubleBE())).toBe(expected);
});

test('uses the RFC 8785 section 3.2.3 property order at every object depth', () => {
  const keys = ['\u20ac', '\r', '\ufb33', '1', '\ud83d\ude00', '\u0080', '\u00f6'];
  const value = Object.fromEntries(keys.map(key => [key, null]));
  expect(stringifyCanonicalJson([value])).toBe('[{"\\r":null,"1":null,"\u0080":null,"\u00f6":null,"\u20ac":null,"\ud83d\ude00":null,"\ufb33":null}]');
  expect(Object.keys(value)).toEqual(['1', ...keys.filter(key => key !== '1')]);
});

test('emits numeric-looking property names in lexical order, including nested arrays', () => {
  const input = { '2': 'x', '10': '\u03b2' };
  expect(stringifyCanonicalJson(input)).toBe('{"10":"\u03b2","2":"x"}');
  expect(canonicalJsonBytes(input)).toEqual(Uint8Array.of(123, 34, 49, 48, 34, 58, 34, 206, 178, 34, 44, 34, 50, 34, 58, 34, 120, 34, 125));
  expect(stringifyCanonicalJson([input, input])).toBe('[{"10":"\u03b2","2":"x"},{"10":"\u03b2","2":"x"}]');
  expect(stringifyDeterministicJson(input)).toBe('{"2":"x","10":"\u03b2"}');
});

test('escapes controls, keeps Unicode unnormalized, and preserves special object keys', () => {
  const object: unknown = JSON.parse('{"b":null,"__proto__":false,"a":true}');
  expect(stringifyCanonicalJson(object)).toBe('{"__proto__":false,"a":true,"b":null}');
  expect(stringifyCanonicalJson('\u0000\b\t\n\f\r\u001f"\\/')).toBe('"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\/"');
  expect(stringifyCanonicalJson(['e\u0301', '\u00e9'])).toBe('["e\u0301","\u00e9"]');
});

test.each([
  ['top-level string', '\ud800', '$'],
  ['nested low surrogate', { values: ['\udc00'] }, '$["values"][0]'],
  ['property name', { ['\ud800']: null }, '$["\\ud800"]'],
])('rejects invalid Unicode in %s with its path', (_name, value, path) => {
  expect(() => canonicalJsonBytes(value)).toThrowError(expect.objectContaining({ code: 'INVALID_UNICODE', path }));
});

test.each([
  [undefined, 'INVALID_JSON_VALUE'], [1n, 'INVALID_JSON_VALUE'],
  [NaN, 'NON_FINITE_NUMBER'], [Infinity, 'NON_FINITE_NUMBER'], [-Infinity, 'NON_FINITE_NUMBER'],
  [Array(2), 'SPARSE_ARRAY'], [new Date(0), 'CUSTOM_PROTOTYPE'],
  [{ [Symbol('key')]: true }, 'SYMBOL_KEY'],
  [Object.defineProperty({}, 'hidden', { value: 1 }), 'INVALID_JSON_VALUE'],
])('rejects values outside the supported JSON data model', (value, code) => {
  expect(() => stringifyCanonicalJson(value)).toThrowError(expect.objectContaining({ code }));
});

test('rejects cycles and accessors without calling user code', () => {
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  expect(() => stringifyCanonicalJson(cyclic)).toThrowError(expect.objectContaining({ code: 'CIRCULAR_REFERENCE' }));
  const getter = vi.fn(() => 7);
  const accessor = Object.defineProperty({}, 'x', { enumerable: true, get: getter });
  expect(() => stringifyCanonicalJson(accessor)).toThrowError(expect.objectContaining({ code: 'ACCESSOR_PROPERTY' }));
  expect(getter).not.toHaveBeenCalled();
});
