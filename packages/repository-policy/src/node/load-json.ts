import { DeterministicJsonError, parseJsonWithUniqueKeys } from '@openge/forge-deterministic-json';

import { readRepositoryBytes } from './read-sources.js';

export interface StrictJsonLoadSuccess {
  readonly ok: true;
  readonly value: unknown;
  readonly utf8Bytes: number;
}

export interface StrictJsonLoadFailure {
  readonly ok: false;
  readonly code: string;
}

export type StrictJsonLoadResult =
  | StrictJsonLoadSuccess
  | StrictJsonLoadFailure;

const decodeJsonText = (
  bytes: Uint8Array,
): string | null => {
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: false,
    }).decode(bytes);
    return text.includes('\ufffd') ? null : text;
  } catch {
    return null;
  }
};

export const parseStrictJsonBytes = (
  bytes: Uint8Array,
  maxBytes: number,
): StrictJsonLoadResult => {
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      code: 'INPUT_LIMIT',
    };
  }

  const text = decodeJsonText(bytes);
  if (text === null) {
    return {
      ok: false,
      code: 'INVALID_UTF8',
    };
  }

  try {
    return { ok: true, value: parseJsonWithUniqueKeys(text), utf8Bytes: bytes.byteLength };
  } catch (error) {
    if (!(error instanceof DeterministicJsonError)) throw error;
    return {
      ok: false,
      code: error.code === 'DUPLICATE_JSON_KEY' ? error.code : 'INVALID_SCHEMA',
    };
  }
};

export const loadStrictJsonFile = async (
  root: string,
  logicalPath: string,
  maxBytes: number,
  fieldPath = 'manifestPath',
): Promise<StrictJsonLoadResult> => {
  const source = await readRepositoryBytes(
    root,
    logicalPath,
    maxBytes,
    fieldPath,
  );
  if (!source.ok) {
    return {
      ok: false,
      code: source.diagnostic.code,
    };
  }
  return parseStrictJsonBytes(source.value.bytes, maxBytes);
};
