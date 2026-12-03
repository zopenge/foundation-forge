import { WorkspaceError } from './contracts.js';

const encoder = new TextEncoder();
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);

export function workspaceBytes(input: string | Uint8Array, limit: number | null): Uint8Array {
  if (typeof input === 'string') {
    if (limit !== null && input.length > limit) throw new WorkspaceError('FILE_TOO_LARGE');
    const bytes = encoder.encode(input);
    if (limit !== null && bytes.byteLength > limit) throw new WorkspaceError('FILE_TOO_LARGE');
    return bytes;
  }
  if (!ArrayBuffer.isView(input) || Reflect.get(typedArray, Symbol.toStringTag, input) !== 'Uint8Array') {
    throw new WorkspaceError('INVALID_OPTIONS');
  }
  const length: number = Reflect.get(typedArray, 'byteLength', input);
  if (limit !== null && length > limit) throw new WorkspaceError('FILE_TOO_LARGE');
  try { return new Uint8Array(input); }
  catch { throw new WorkspaceError('INVALID_OPTIONS'); }
}
