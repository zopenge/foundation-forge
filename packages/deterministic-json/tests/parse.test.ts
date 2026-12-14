import { expect, it } from 'vitest';
import { DeterministicJsonError, parseJsonWithUniqueKeys } from '../src/index.js';

it('preserves plain JSON semantics and scopes keys independently in sibling objects', () => {
  const text = ' \t[{"k":"https://example.invalid/a/*b*/","\\u0061":false},{"k":null,"a":-0.1e2}]\r\n';
  expect(parseJsonWithUniqueKeys(text)).toEqual([{ k: 'https://example.invalid/a/*b*/', a: false }, { k: null, a: -10 }]);
  expect(parseJsonWithUniqueKeys('"[{},:]\\"\\\\"')).toBe('[{},:]"\\');
  expect(parseJsonWithUniqueKeys('{"a":1,"A":2,"é":3,"e\\u0301":4}')).toEqual({ a: 1, A: 2, é: 3, 'e\u0301': 4 });
  const data = parseJsonWithUniqueKeys('{"__proto__":true,"constructor":0}');
  expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
  expect(data).toEqual({ ['__proto__']: true, constructor: 0 });
});

it.each([
  ['{"":1,"":0}', ''],
  ['{"a":true, "\\u0061":false}', 'a'],
  ['[{"z":{"\\"":null,"\\"":2}}]', '"'],
  ['{"__proto__":{}, "__proto__":4}', '__proto__'],
  ['{"😀":"a","\\ud83d\\ude00":"b"}', '😀'],
  ['{"a": [{"x":"a"}], "a" \r\n: 2}', 'a'],
])('detects the second occurrence of a decoded key in %s', (text, key) => {
  expect(() => parseJsonWithUniqueKeys(text)).toThrowError(expect.objectContaining({
    code: 'DUPLICATE_JSON_KEY', details: expect.objectContaining({ key }),
  }));
});

it.each(['', '-', '["x",]', '{"a":1,}', '{"x":}', '/* no */true', '[01]', 'true false', 'NaN',
  '{"\\x41":0}', '"unterminated', '"\n"', '\ufeff{}', 'null\u00a0'])('rejects invalid text %j', text => {
  expect(() => parseJsonWithUniqueKeys(text)).toThrowError(expect.objectContaining({ code: 'INVALID_JSON_SYNTAX' }));
});

it('rejects overflow in numeric tokens without interpreting string contents', () => {
  expect(parseJsonWithUniqueKeys('["1e999", -0, 1e-999]')).toEqual(['1e999', -0, 0]);
  for (const text of ['1e999', '{"x":[-1.25E+400]}', '9'.repeat(400)]) {
    expect(() => parseJsonWithUniqueKeys(text)).toThrowError(expect.objectContaining({ code: 'NON_FINITE_NUMBER' }));
  }
});

it('bounds open containers, including empty ones, without depending on the JS call stack', () => {
  expect(parseJsonWithUniqueKeys('42', { maxDepth: 0 })).toBe(42);
  expect(parseJsonWithUniqueKeys('[{"x":"[["}]', { maxDepth: 2 })).toEqual([{ x: '[[' }]);
  expect(() => parseJsonWithUniqueKeys('[{}]', { maxDepth: 1 })).toThrowError(expect.objectContaining({
    code: 'DEPTH_LIMIT', details: { maxDepth: 1, offset: 1 },
  }));
  expect(() => parseJsonWithUniqueKeys('['.repeat(50000) + ']'.repeat(50000)))
    .toThrowError(expect.objectContaining({ code: 'DEPTH_LIMIT' }));
  for (const maxDepth of [-1, 1.1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => parseJsonWithUniqueKeys('[]', { maxDepth })).toThrowError(expect.objectContaining({ code: 'INVALID_OPTIONS' }));
  }
  expect(() => Reflect.apply(parseJsonWithUniqueKeys, null, [42])).toThrow(DeterministicJsonError);
});
