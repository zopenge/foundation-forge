import { artifactIntegrityErrorCodes } from './contracts.js';
import { ArtifactIntegrityError } from './errors.js';

// 内建 getter 读取 TypedArray 的实际种类，适用于不同 realm，也不受自定义标签影响。
const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag,
)?.get;

export function assertByteView(value: unknown): asserts value is Uint8Array {
  if (!ArrayBuffer.isView(value) || typedArrayName?.call(value) !== 'Uint8Array') {
    throw new ArtifactIntegrityError(artifactIntegrityErrorCodes.invalidBytes);
  }
}
