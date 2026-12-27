import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { ArchiveSafetyError, inspectArchiveEntries, validateArchiveEntryPath } from '@openge/forge-archive-safety';
import { asArtifactByteView, createArtifactIntegrityAccumulator } from '@openge/forge-artifact-integrity/stream';
import {
  TarArchiveError, tarArchiveDefaultLimits, type TarArchiveEntry, type TarArchiveInspection, type TarArchiveReadOptions,
} from './contracts.js';
import { readExtension, readHeader } from './format.js';
import { assertLimit, checkSignal, TarReader } from './reader.js';

function plan(options: TarArchiveReadOptions) {
  const { format, limits: input, pathCaseSensitivity = 'case-sensitive', readFiles = [], signal } = options;
  const limits = { ...tarArchiveDefaultLimits, ...input };
  if ((format !== 'tgz' && format !== 'tar') ||
      (pathCaseSensitivity !== 'case-sensitive' && pathCaseSensitivity !== 'case-insensitive') ||
      Object.values(limits).some(value => !Number.isSafeInteger(value) || value <= 0) ||
      !Array.isArray(readFiles) || readFiles.length > limits.maxEntries ||
      readFiles.some(path => typeof path !== 'string' || !path || path.endsWith('/'))) {
    throw new TarArchiveError('INVALID_OPTIONS');
  }
  checkSignal(signal);
  const requested = new Set<string>(readFiles);
  for (const path of requested) validateArchiveEntryPath(path);
  return { format, limits, pathCaseSensitivity, requested, signal };
}

async function readEntries(
  source: AsyncIterable<Uint8Array>, { limits, pathCaseSensitivity, requested, signal }: ReturnType<typeof plan>,
): Promise<TarArchiveInspection> {
  const reader = new TarReader(source, limits.maxTarBytes, signal);
  const entries: TarArchiveEntry[] = [];
  let expanded = 0, retained = 0, metadata = 0;
  let extension: ReturnType<typeof readExtension> | undefined;
  for (;;) {
    const block = await reader.read(512);
    if (block.every(byte => byte === 0)) break;
    const { type, size, name } = readHeader(block, extension?.path);
    if (type === 'x' || type === 'L' || type === 'g') {
      if (extension || !size) throw new TarArchiveError('INVALID_TAR');
      metadata += size;
      assertLimit(metadata, limits.maxMetadataBytes);
      assertLimit(size, limits.maxTarBytes);
      const decoded = readExtension(type, await reader.read(size));
      if (type !== 'g') extension = decoded;
      await reader.padding(size);
      continue;
    }
    if (extension?.size !== undefined && extension.size !== size) throw new TarArchiveError('INVALID_TAR');
    extension = undefined;
    assertLimit(entries.length + 1, limits.maxEntries);
    validateArchiveEntryPath(name);
    if (type === '5') {
      if (size) throw new TarArchiveError('INVALID_TAR');
      entries.push({ kind: 'directory', path: name.endsWith('/') ? name.slice(0, -1) : name });
      continue;
    }
    if (type !== '0' && type !== '\0') throw new TarArchiveError('UNSUPPORTED_ENTRY');
    if (name.endsWith('/')) throw new TarArchiveError('UNSAFE_ARCHIVE');
    assertLimit(size, limits.maxEntryBytes);
    expanded += size;
    assertLimit(expanded, limits.maxExpandedBytes);
    assertLimit(expanded, limits.maxTarBytes);
    const keep = requested.delete(name);
    if (keep) retained += size;
    assertLimit(retained, limits.maxRetainedBytes);
    const bytes = keep ? new Uint8Array(size) : undefined;
    const digest = createArtifactIntegrityAccumulator();
    let length = 0;
    await reader.consume(size, part => {
      digest.update(part);
      bytes?.set(part, length);
      length += part.length;
    });
    await reader.padding(size);
    entries.push({ kind: 'file', path: name, uncompressedBytes: length,
      sha256: digest.finish().sha256, ...(bytes && { bytes }) });
  }
  if (extension) throw new TarArchiveError('INVALID_TAR');
  const tarBytes = await reader.finish();
  checkSignal(signal);
  const summary = inspectArchiveEntries(entries, limits, pathCaseSensitivity);
  if (requested.size) throw new TarArchiveError('MEMBER_NOT_FOUND');
  return { tarBytes, entries, summary };
}

async function* raw(bytes: Uint8Array) {
  yield bytes;
}

export async function inspectTarArchive(input: Uint8Array, options: TarArchiveReadOptions): Promise<TarArchiveInspection> {
  let decodingGzip = false;
  try {
    const settings = plan(options);
    const view = asArtifactByteView(input);
    assertLimit(view.byteLength, settings.limits.maxArchiveBytes);
    // 异步解码前冻结输入范围，避免调用者复用缓冲区时出现清单与内容不一致。
    const bytes = new Uint8Array(view);
    if (settings.format === 'tar') return await readEntries(raw(bytes), settings);
    decodingGzip = true;
    const gzip = createGunzip();
    const result = await pipeline([bytes], gzip, (chunks: AsyncIterable<Uint8Array>) => readEntries(chunks, settings),
      { signal: settings.signal });
    if (gzip.bytesWritten !== bytes.byteLength) throw new TarArchiveError('INVALID_GZIP');
    checkSignal(settings.signal);
    return result;
  } catch (error) {
    if (error instanceof TarArchiveError) throw error;
    if (error instanceof ArchiveSafetyError) throw new TarArchiveError('UNSAFE_ARCHIVE', error);
    checkSignal(options?.signal);
    throw new TarArchiveError(decodingGzip ? 'INVALID_GZIP' : 'INVALID_OPTIONS', error);
  }
}
