import { deterministicJsonErrorCodes, type JsonValue } from './contracts.js';
import { DeterministicJsonError } from './errors.js';
import { cloneJsonValue, compareCodeUnits } from './validation.js';

// Unicode 模式将有效代理对视为单个码点，此范围只匹配孤立代理码元。
const loneSurrogate = /[\uD800-\uDFFF]/u;

function requireUnicode(text: string, path: string): void {
  if (loneSurrogate.test(text)) {
    throw new DeterministicJsonError(deterministicJsonErrorCodes.invalidUnicode, path);
  }
}

function serialize(value: JsonValue, path: string): string {
  if (typeof value === 'string') requireUnicode(value, path);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const elements: readonly JsonValue[] = value;
    return '[' + elements.map((item, index) => serialize(item, path + '[' + index + ']')).join(',') + ']';
  }
  // 直接输出已排序的键，避免 JS 对象枚举把整数字符串键排回数值顺序。
  const entries = Object.entries<JsonValue>(value).sort(([left], [right]) => compareCodeUnits(left, right));
  const properties = entries.map(([key, item]) => {
    const name = JSON.stringify(key);
    const childPath = path + '[' + name + ']';
    requireUnicode(key, childPath);
    return name + ':' + serialize(item, childPath);
  });
  return '{' + properties.join(',') + '}';
}

export const stringifyCanonicalJson = (value: unknown): string => serialize(cloneJsonValue(value), '$');

export const canonicalJsonBytes = (value: unknown): Uint8Array => new TextEncoder().encode(stringifyCanonicalJson(value));
