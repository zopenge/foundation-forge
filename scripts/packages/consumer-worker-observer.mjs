import { recordTestWorkerEvent } from '../testing/test-worker-events.mjs';

recordTestWorkerEvent('start', { kind: 'consumer' });
process.once('exit', () => recordTestWorkerEvent('finish', { kind: 'consumer' }));
