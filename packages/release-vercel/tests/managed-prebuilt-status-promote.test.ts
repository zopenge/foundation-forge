import { it } from 'vitest';
import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';

it('reports the blocked candidate with the original promote effect evidence', () => expectBlockedCandidateStatus('promote'), 300_000);
