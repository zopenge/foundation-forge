export type JsonPrimitive = boolean | null | number | string;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export const deterministicJsonErrorCodes = {
  accessorProperty: 'ACCESSOR_PROPERTY',
  circularReference: 'CIRCULAR_REFERENCE',
  customPrototype: 'CUSTOM_PROTOTYPE',
  depthLimit: 'DEPTH_LIMIT',
  duplicateJsonKey: 'DUPLICATE_JSON_KEY',
  invalidJsonSyntax: 'INVALID_JSON_SYNTAX',
  invalidJsonValue: 'INVALID_JSON_VALUE',
  invalidUnicode: 'INVALID_UNICODE',
  invalidOptions: 'INVALID_OPTIONS',
  nonFiniteNumber: 'NON_FINITE_NUMBER',
  sparseArray: 'SPARSE_ARRAY',
  symbolKey: 'SYMBOL_KEY',
} as const;

export type DeterministicJsonErrorCode = typeof deterministicJsonErrorCodes[
  keyof typeof deterministicJsonErrorCodes
];

export interface DeterministicJsonStringifyOptions {
  readonly space?: number | string;
  readonly trailingNewline?: boolean;
}

export interface JsonParseOptions {
  /** 同时打开的对象与数组数量上限，标量深度为零。 */
  readonly maxDepth?: number;
}
