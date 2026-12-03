import { pathSafetyErrorCodes } from './contracts.js';
import { PathSafetyError } from './errors.js';

const drivePathPattern = /^[A-Za-z]:/u;
// Unicode 模式将合法代理对视为单个码点，仅匹配孤立代理码元。
const loneSurrogatePattern = /[\uD800-\uDFFF]/u;
const reservedFileStem = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/iu;

export const validatePortableRelativePath = (path: string): string => {
  const segments = path.split('/');
  if (
    path.length === 0
    || path.includes('\\')
    || path.includes('\0')
    || loneSurrogatePattern.test(path)
    || path.startsWith('/')
    || drivePathPattern.test(path)
    || segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    throw new PathSafetyError(pathSafetyErrorCodes.invalidRelativePath, { path });
  }
  return path;
};

export const normalizePortableRelativePath = (path: string): string => (
  validatePortableRelativePath(path.replaceAll('\\', '/'))
);

/** 用于真实文件及跨平台虚拟文件，拒绝 Windows 设备名、数据流和会产生别名的尾字符。 */
export function validatePortableFilePath(path: string): string {
  if (typeof path !== 'string' || /[<>:"|?*]/u.test(path)
    || [...path].some(character => character.charCodeAt(0) < 32)
    || path.split('/').some(part => /[. ]$/u.test(part) || reservedFileStem.test(part))) {
    throw new PathSafetyError(pathSafetyErrorCodes.invalidRelativePath);
  }
  return validatePortableRelativePath(path);
}
