import type { ArtifactIntegrity } from '@openge/forge-artifact-integrity';
import { asArtifactByteView, createArtifactIntegrityAccumulator } from '@openge/forge-artifact-integrity/stream';
import {
  ArtifactTransferError, type ArtifactCommitState, type ArtifactStreamSink, type ArtifactTransferOptions,
  type ArtifactTransferReceipt, type ArtifactVerificationOptions,
} from './contracts.js';
import { closeWithin, TransferOperation } from './operation.js';
import { reserveFile } from './session.js';

type Input = Omit<ArtifactTransferOptions, 'sink'>;
const claimedSinks = new WeakSet<ArtifactStreamSink>();

function startHash(expected?: ArtifactIntegrity) {
  try { return createArtifactIntegrityAccumulator(expected); }
  catch { throw new ArtifactTransferError('INVALID_OPTIONS'); }
}

function readBytes(value: unknown) {
  try { return asArtifactByteView(value); }
  catch { throw new ArtifactTransferError('INVALID_BYTES'); }
}

async function processStream(input: Input, sink?: ArtifactStreamSink): Promise<ArtifactIntegrity> {
  const { session, source, expected, signal } = input;
  if (typeof source?.open !== 'function'
    || (signal !== undefined && (typeof signal?.addEventListener !== 'function' || typeof signal?.removeEventListener !== 'function'))) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  if (signal?.aborted) throw new ArtifactTransferError('OPERATION_ABORTED');
  if (sink && claimedSinks.has(sink)) throw new ArtifactTransferError('INVALID_OPTIONS');
  const hash = startHash(expected);
  const slot = reserveFile(session);
  if (sink) claimedSinks.add(sink);
  const operation = new TransferOperation(session.limits.timeoutMilliseconds, signal);
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let ended = false;
  let commit: ArtifactCommitState = 'not-started';
  let sinkInFlight = false;
  try {
    operation.check();
    try { iterator = source.open(operation.signal, slot.readBudget)[Symbol.asyncIterator](); }
    catch { throw new ArtifactTransferError('SOURCE_FAILED'); }
    if (typeof iterator?.next !== 'function') throw new ArtifactTransferError('SOURCE_FAILED');
    const reader = iterator;
    while (!ended) {
      const next = await operation.run(() => reader.next(), 'SOURCE_FAILED');
      operation.check();
      if (!next || typeof next !== 'object') throw new ArtifactTransferError('SOURCE_FAILED');
      if (next.done) { ended = true; break; }
      const bytes = readBytes(next.value);
      slot.charge(bytes.byteLength);
      if (sink) {
        const snapshot = new Uint8Array(bytes);
        hash.update(snapshot);
        sinkInFlight = true;
        await operation.run(() => sink.write(snapshot, operation.signal), 'WRITE_FAILED');
        sinkInFlight = false;
      } else {
        hash.update(bytes);
      }
      await operation.yieldIfNeeded();
    }
    let integrity: ArtifactIntegrity;
    try { integrity = hash.finish(); }
    catch { throw new ArtifactTransferError('INTEGRITY_MISMATCH'); }
    if (sink) {
      sinkInFlight = true;
      await operation.run(async () => {
        commit = 'unknown';
        await sink.commit(integrity, operation.signal);
        commit = 'committed';
      }, 'COMMIT_UNKNOWN');
    }
    operation.check();
    slot.release();
    return integrity;
  } catch (cause) {
    const code = cause instanceof ArtifactTransferError ? cause.code : 'SOURCE_FAILED';
    operation.stop(code);
    const cleanup = await closeWithin(async closeSignal => {
      const stopReading = Promise.resolve().then(() => !ended && iterator?.return ? iterator.return() : undefined);
      const stopWriting = (sinkInFlight ? operation.pending : Promise.resolve()).then(async () => {
        if (sink && commit !== 'committed') await sink.abort(closeSignal);
      });
      const settled = await Promise.allSettled([operation.pending, stopReading, stopWriting]);
      return settled.some(item => item.status === 'rejected') ? 'failed' : operation.providerCleanup;
    }, session.limits.closeTimeoutMilliseconds, slot.release);
    throw new ArtifactTransferError(code, commit, cleanup);
  } finally {
    operation.detach();
  }
}

export async function transferArtifactStream(options: ArtifactTransferOptions): Promise<ArtifactTransferReceipt> {
  const sink = options?.sink;
  if (typeof sink?.write !== 'function' || typeof sink.commit !== 'function' || typeof sink.abort !== 'function') {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  return { status: 'committed', ...await processStream(options, sink) };
}

export async function verifyArtifactStream(options: ArtifactVerificationOptions): Promise<ArtifactIntegrity> {
  if (!options?.expected) throw new ArtifactTransferError('INVALID_OPTIONS');
  return processStream(options);
}
