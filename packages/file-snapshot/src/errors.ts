export type FileSnapshotErrorCode = 'INVALID_OPTIONS' | 'INVALID_SOURCE' | 'INTEGRITY_MISMATCH'
  | 'BUDGET_EXCEEDED' | 'OPERATION_ABORTED' | 'CLOSURE_UNCONFIRMED';

export class FileSnapshotError extends Error {
  readonly code: FileSnapshotErrorCode;
  readonly operationFailure: FileSnapshotErrorCode | undefined;

  constructor(code: FileSnapshotErrorCode, operationFailure?: FileSnapshotErrorCode) {
    super(code);
    this.name = 'FileSnapshotError';
    this.code = code;
    this.operationFailure = operationFailure;
  }
}

export function sourceFailure(error: unknown): FileSnapshotError {
  return error instanceof FileSnapshotError ? error : new FileSnapshotError('INVALID_SOURCE');
}
