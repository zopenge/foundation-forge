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

/** 返回当前 realm 的零复制视图。预算判断只信任 TypedArray 的内部边界。 */
export function asArtifactByteView(value: unknown): Uint8Array {
  assertByteView(value);
  const prototype = Object.getPrototypeOf(Uint8Array.prototype);
  const buffer: ArrayBufferLike = Reflect.get(prototype, 'buffer', value);
  const offset: number = Reflect.get(prototype, 'byteOffset', value);
  const length: number = Reflect.get(prototype, 'byteLength', value);
  try {
    return new Uint8Array(buffer, offset, length);
  } catch {
    throw new ArtifactIntegrityError(artifactIntegrityErrorCodes.invalidBytes);
  }
}
