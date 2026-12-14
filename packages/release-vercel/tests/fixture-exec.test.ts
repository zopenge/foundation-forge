import { expect, it } from 'vitest';
import { fixtureExec } from './helpers/fixture-exec.js';

it('sends EOF to non-interactive child processes and returns their output after close', async ({ signal }) => {
  const code = `process.stdin.once('end', () => process.stdout.write('stdin ended')); process.stdin.resume();`;
  const result = await fixtureExec(process.execPath, ['-e', code], { signal, timeout: 3000 });
  expect(result).toEqual({ stdout: 'stdin ended', stderr: '' });
});
