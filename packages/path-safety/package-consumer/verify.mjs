import process from 'node:process';
import assert from 'node:assert/strict';

import { validatePortableFilePath, validatePortableRelativePath } from '@openge/forge-path-safety';
import { resolvePathWithinRoot } from '@openge/forge-path-safety/node';

if (validatePortableRelativePath('assets/file.bin') !== 'assets/file.bin') {
  throw new Error('portable path consumer smoke failed');
}
const resolved = resolvePathWithinRoot(process.cwd(), 'assets/file.bin').replaceAll('\\', '/');
assert.equal(validatePortableFilePath('assets/file.bin'), 'assets/file.bin');
assert.throws(() => validatePortableFilePath('assets/COM¹.txt'), { code: 'INVALID_RELATIVE_PATH' });
if (!resolved.endsWith('/assets/file.bin')) throw new Error('root containment consumer smoke failed');
