import { it } from 'vitest';
import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';

it('reports the blocked candidate with the original none effect evidence', () => expectBlockedCandidateStatus('none'), 300_000);
