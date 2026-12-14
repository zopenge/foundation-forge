import { expect, it } from 'vitest';
import { parseStrictJsonBytes } from '../src/node/load-json.js';

it.each([
  ['{"":1,"":2}', 'DUPLICATE_JSON_KEY'],
  ['{"extensions":[{"k":1,"\\u006b":2}]}', 'DUPLICATE_JSON_KEY'],
  ['{"x":1e999}', 'INVALID_SCHEMA'],
  ['['.repeat(5000) + ']'.repeat(5000), 'INVALID_SCHEMA'],
])('rejects ambiguous or unrepresentable policy input %#', (text, code) => {
  const bytes = new TextEncoder().encode(text);
  expect(parseStrictJsonBytes(bytes, bytes.length)).toEqual({ ok: false, code });
});
