import { throws } from 'node:assert/strict';
import { TextEncoder } from 'node:util';

import { createJsonLinesDecoder, JsonLinesError, parseJsonLines } from '@openge/forge-json-lines';

if (parseJsonLines('{"a":1}\n').length !== 1) throw new Error('JSON Lines consumer smoke failed');

const decoder = createJsonLinesDecoder();
throws(() => decoder.push(new TextEncoder().encode('1\n\uFEFF2\n')), (error) =>
  error instanceof JsonLinesError && error.code === 'INVALID_JSON' && error.line === 2 && error.byteOffset === 2,
);
