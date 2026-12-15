export type PrivateDirectoryErrorCode = 'INVALID_OPTIONS' | 'INVALID_PATH' | 'NOT_FOUND' | 'NOT_PRIVATE'
  | 'IDENTITY_CHANGED' | 'OPERATION_ABORTED' | 'IO_FAILED' | 'CLOSURE_UNCONFIRMED' | 'UNSUPPORTED_PLATFORM';

export class PrivateDirectoryError extends Error {
  constructor(readonly code: PrivateDirectoryErrorCode, readonly operationFailure?: PrivateDirectoryErrorCode) {
    super(code);
    this.name = 'PrivateDirectoryError';
  }
}

export function failure(error: unknown): PrivateDirectoryError {
  return error instanceof PrivateDirectoryError ? error : new PrivateDirectoryError('IO_FAILED');
}
