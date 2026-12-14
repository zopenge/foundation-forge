import { collectBytes, fromReadableStream } from '@openge/forge-byte-stream';
import type {
  InspectNpmVersionOptions, NpmPackageMetadataResult, NpmVersionInspection, ReadNpmPackageMetadataOptions,
} from './contracts.js';
import { readFailure, request } from './request.js';
import {
  checkEntry, registryBase, validIntegrity, validLimit, validName, validPackage, validTag, validVersion,
} from './validation.js';

export async function readNpmPackageMetadata(options: ReadNpmPackageMetadataOptions): Promise<NpmPackageMetadataResult> {
  const { name, signal, maxBytes = 8 * 1024 * 1024, format = 'full' } = options;
  const registry = registryBase(options.registry);
  if (!registry || !validName(name) || !validLimit(maxBytes) ||
      (format !== 'full' && format !== 'abbreviated') || typeof options.fetch !== 'function') {
    return { status: 'unknown', code: 'INVALID_INPUT' };
  }
  const full = format === 'full';
  const path = full ? encodeURIComponent(name) : name.replace('/', '%2F');
  const accept = full ? 'application/json' : 'application/vnd.npm.install-v1+json';
  const response = await request(options, registry + '/' + path, accept);
  if (response.status === 'unknown') {
    if (response.code === 'HTTP_ERROR' && response.httpStatus === 404) return { status: 'absent', name };
    return response;
  }
  let bytes: Uint8Array;
  try {
    bytes = await collectBytes(fromReadableStream(response.body), { maxBytes, ...(signal && { signal }) });
  } catch (error) {
    return readFailure(error);
  }
  if (signal?.aborted) return { status: 'unknown', code: 'ABORTED' };
  let metadata: unknown;
  try {
    metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { status: 'unknown', code: 'INVALID_METADATA' };
  }
  if (!validPackage(metadata, name)) return { status: 'unknown', code: 'INVALID_METADATA' };
  return { status: 'found', name, registry, metadata };
}

export function inspectNpmVersion(options: InspectNpmVersionOptions): NpmVersionInspection {
  const { result, version, tag, expectedIntegrity } = options;
  if (!validVersion(version) || (tag !== undefined && !validTag(tag)) ||
      (expectedIntegrity !== undefined && !validIntegrity(expectedIntegrity))) {
    return { status: 'unknown', code: 'INVALID_INPUT' };
  }
  if (result.status !== 'found') return result;
  const { metadata, name } = result;
  const tags = metadata['dist-tags'] ?? {};
  const evidence = {
    matchingTags: Object.keys(tags).filter(key => tags[key] === version).sort(),
    ...(tag !== undefined && Object.hasOwn(tags, tag) && { tagVersion: tags[tag] }),
  };
  if (!Object.hasOwn(metadata.versions, version)) {
    return { status: evidence.matchingTags.length ? 'tag_first' : 'version_missing', ...evidence };
  }
  const entry = checkEntry(result.registry, name, version, metadata.versions[version]);
  if (entry.status === 'unknown') return entry;
  const { versionMetadata } = entry;
  if (expectedIntegrity !== undefined && versionMetadata.dist.integrity !== expectedIntegrity) {
    return { status: 'conflict', code: 'INTEGRITY_MISMATCH', versionMetadata, ...evidence };
  }
  return { status: expectedIntegrity === undefined ? 'present' : 'integrity_match', versionMetadata, ...evidence };
}
