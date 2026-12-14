import './helpers/publication-input.js';
import { expect, it } from 'vitest';
import { fixtureWithComponentQueries } from './helpers/prebuilt-publication-fixture.js';
import { runRelease } from '../src/node.js';
import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';

it('reports the blocked candidate with the original acceptance effect evidence', async () => {
  const value = await fixtureWithComponentQueries(false, [{ command: 'node', args: ['-e', 'process.exit(23)'] }]);
  const published = await runRelease({ command: 'publish', cwd: value.cwd, transport: value.transport });
  expect(published.steps.map(step => step.name)).not.toContain('install');
  expect(published.steps.find(step => step.name === 'prepare:0')).toMatchObject({ ok: true, exitCode: 0 });
  await expectBlockedCandidateStatus(value, published, 'acceptance');
}, 300_000);
