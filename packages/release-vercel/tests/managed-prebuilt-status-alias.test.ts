import { it } from 'vitest';
import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';

it('reports the blocked candidate with the original alias effect evidence', () => expectBlockedCandidateStatus('alias'), 300_000);
