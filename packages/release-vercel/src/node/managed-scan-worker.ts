import { lstatSync, opendirSync, readlinkSync, realpathSync, statfsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { ReleaseError } from './errors.js';
import { scanManagedUsage, type ManagedScanFilesystem, type ManagedUsageProgress } from './managed-io.js';
import type { ScanProgress, ScanReply, ScanRequest } from './managed-scan-channel.js';
import { ScanFailureWitness } from './managed-scan-witness.js';

const filesystem: ManagedScanFilesystem = {
  lstat: lstatSync, readlink: readlinkSync, realpath: realpathSync.native, statfs: statfsSync,
  opendir(path) {
    const directory = opendirSync(path, { bufferSize: 128 });
    return {
      close: () => directory.closeSync(),
      *[Symbol.iterator]() {
        try { for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) yield entry; }
        finally { directory.closeSync(); }
      },
    };
  },
};

async function observe(request: ScanRequest): Promise<ScanReply> {
  const snapshot: ScanProgress = { entriesVisited: 0, phase: 'scan' };
  const origin = performance.now() - Number(process.hrtime.bigint() - BigInt(request.started)) / 1_000_000;
  const witness = new ScanFailureWitness(origin, witness => process.send?.({ type: 'progress', progress: snapshot, witness } satisfies ScanReply));
  let lastReported = 0;
  const progress: ManagedUsageProgress = {
    get entriesVisited() { return snapshot.entriesVisited; },
    set entriesVisited(value) {
      snapshot.entriesVisited = value;
      if (value - lastReported >= 1024) {
        lastReported = value;
        process.send?.({ type: 'progress', progress: snapshot, witness: witness.snapshot() } satisfies ScanReply);
      }
    },
    get phase() { return snapshot.phase; },
    set phase(value) { snapshot.phase = value; },
    get checkoutPayloadChanged() { return Boolean(snapshot.checkoutPayloadChanged); },
    set checkoutPayloadChanged(value) { snapshot.checkoutPayloadChanged = Boolean(value); },
    failureWitness: witness,
  };
  try { return { type: 'result', usage: await scanManagedUsage(request.paths, undefined, progress, filesystem), progress: snapshot, witness: witness.snapshot() }; }
  catch (error) {
    const diagnostic = error instanceof ReleaseError ? error : new ReleaseError('BUDGET_UNKNOWN', { reason: 'OBSERVATION_FAILED' });
    return { type: 'failure', code: diagnostic.code, details: diagnostic.details, progress: snapshot, witness: witness.snapshot(error, true) };
  }
}

process.on('message', (request: ScanRequest) => { void observe(request).then(reply => process.send?.(reply)); });
