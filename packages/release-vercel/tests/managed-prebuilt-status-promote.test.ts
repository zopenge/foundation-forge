import { expectBlockedCandidateStatus } from './helpers/prebuilt-status-fixture.js';
import { fullReleaseIntegration } from './helpers/full-release-integration.js';

fullReleaseIntegration('reports the blocked candidate with the original promote effect evidence', () => expectBlockedCandidateStatus('promote'), 300_000);
