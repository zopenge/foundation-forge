import { captureFileSnapshot, FileSnapshotError, type FileSnapshot } from '@openge/forge-file-snapshot';
import type { OperationBudget } from '../budget.js';
import type { ArtifactObjectDescriptor } from '../contracts.js';
import { ArtifactPublicationError } from '../errors.js';

export async function readControlledFile(root: string, path: string, expected: ArtifactObjectDescriptor,
  budget: OperationBudget): Promise<Uint8Array> {
  try { return (await captureControlledFile(root, path, expected.byteLength, budget, expected.byteLength)).bytes; }
  catch (error) {
    throw new ArtifactPublicationError(error instanceof ArtifactPublicationError ? error.code : 'INVALID_SOURCE', { key: expected.key });
  }
}

export type ControlledFileCapture = FileSnapshot;

async function checkSnapshot<T>(budget: OperationBudget, operation: () => Promise<T>): Promise<T> {
  budget.assertActive();
  let result: T;
  try { result = await operation(); }
  catch (error) {
    if (error instanceof FileSnapshotError && error.code === 'CLOSURE_UNCONFIRMED') budget.markUnconfirmedResource();
    else budget.assertActive();
    throw new ArtifactPublicationError(error instanceof FileSnapshotError ? error.code : 'INVALID_SOURCE');
  }
  budget.assertActive();
  return result;
}

export async function captureControlledFile(root: string, path: string, maximum: number,
  budget: OperationBudget, expectedLength?: number): Promise<ControlledFileCapture> {
  const snapshot = await checkSnapshot(budget, () => captureFileSnapshot({
    rootDirectory: root, path, maxBytes: maximum, hardLinks: 'allow', signal: budget.context().signal,
    deadlineMilliseconds: budget.deadlineMilliseconds,
    ...(expectedLength === undefined ? {} : { expectedByteLength: expectedLength }),
  }));
  return { ...snapshot, verify: () => checkSnapshot(budget, snapshot.verify) };
}
