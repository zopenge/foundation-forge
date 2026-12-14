import { it } from 'vitest';
import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';

it('reports the blocked candidate with the original acceptance effect evidence', () => expectBlockedCandidateStatus('acceptance'), 300_000);
