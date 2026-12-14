import { deterministicJsonErrorCodes as codes, type JsonParseOptions, type JsonValue } from './contracts.js';
import { DeterministicJsonError } from './errors.js';

function parse(text: string): JsonValue {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    // 原生 SyntaxError 可能包含输入内容。
    throw new DeterministicJsonError(codes.invalidJsonSyntax, '$');
  }
}

function stringEnd(text: string, start: number): number {
  for (let at = start + 1; at < text.length; at++) {
    if (text[at] === '"') return at + 1;
    if (text[at] === '\\') at++;
  }
  throw new DeterministicJsonError(codes.invalidJsonSyntax, '$', { offset: start });
}

/**
 * 在构造对象前检查原文，否则重复键会被后一个值覆盖。
 * 只扫描需要提前检查的词法单元，完整语法和转义规则交给 JSON.parse。
 */
export function parseJsonWithUniqueKeys(text: string, options: JsonParseOptions = {}): JsonValue {
  const { maxDepth = 64 } = options;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) throw new DeterministicJsonError(codes.invalidOptions, '$');
  if (typeof text !== 'string') throw new DeterministicJsonError(codes.invalidJsonSyntax, '$');

  const stack: (Set<string> | null)[] = [];
  const number = /-?[0-9]+(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?/y;
  for (let at = 0; at < text.length;) {
    const offset = at;
    const char = text.charAt(at++);
    if (char === '{' || char === '[') {
      if (stack.length === maxDepth) throw new DeterministicJsonError(codes.depthLimit, '$', { maxDepth, offset });
      stack.push(char === '{' ? new Set() : null);
    } else if (char === '}' || char === ']') {
      stack.pop();
    } else if (char === '"') {
      const end = stringEnd(text, offset);
      at = end;
      while (at < text.length && /[ \t\r\n]/u.test(text.charAt(at))) at++;
      const keys = stack.at(-1);
      if (keys && text[at] === ':') {
        const key = parse(text.slice(offset, end)) as string;
        if (keys.has(key)) throw new DeterministicJsonError(codes.duplicateJsonKey, '$', { key, offset });
        keys.add(key);
      }
    } else if (char === '-' || (char >= '0' && char <= '9')) {
      number.lastIndex = offset;
      const token = number.exec(text);
      if (!token) throw new DeterministicJsonError(codes.invalidJsonSyntax, '$', { offset });
      if (!Number.isFinite(Number(token[0]))) throw new DeterministicJsonError(codes.nonFiniteNumber, '$', { offset });
      at = number.lastIndex;
    }
  }
  return parse(text);
}
