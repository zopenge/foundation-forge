import { sha512 } from '@noble/hashes/sha2.js';
import { ByteStreamError, consumeBytes, fromReadableStream } from '@openge/forge-byte-stream';
import type { NpmTarballVerification, VerifyNpmTarballOptions } from './contracts.js';
import { readFailure, request } from './request.js';
import { checkEntry, registryBase, validIntegrity, validLimit, validName, validVersion } from './validation.js';

export async function verifyNpmTarball(options: VerifyNpmTarballOptions): Promise<NpmTarballVerification> {
  const { name, version, expectedIntegrity, maxBytes, expectedBytes, signal } = options;
  const registry = registryBase(options.registry);
  if (!registry || !validName(name) || !validVersion(version) || !validIntegrity(expectedIntegrity) ||
      !validLimit(maxBytes) || (expectedBytes !== undefined && (!validLimit(expectedBytes) || expectedBytes > maxBytes)) ||
      typeof options.fetch !== 'function') {
    return { status: 'unknown', code: 'INVALID_INPUT' };
  }
  const entry = checkEntry(registry, name, version, options.versionMetadata);
  if (entry.status === 'unknown') return entry;
  const { integrity } = entry.versionMetadata.dist;
  if (integrity !== expectedIntegrity) {
    return { status: 'conflict', source: 'metadata', code: 'INTEGRITY_MISMATCH', integrity };
  }

  const response = await request(options, entry.url, 'application/octet-stream');
  if (response.status === 'unknown') return response;
  const hash = sha512.create();
  try {
    const byteLength = await consumeBytes(fromReadableStream(response.body), {
      maxBytes, ...(expectedBytes !== undefined && { expectedBytes }), ...(signal && { signal }),
    }, chunk => { hash.update(chunk); });
    if (signal?.aborted) return { status: 'unknown', code: 'ABORTED' };
    if (byteLength === 0) return { status: 'conflict', source: 'tarball', code: 'LENGTH_MISMATCH' };
    const actual = 'sha512-' + btoa(String.fromCharCode(...hash.digest()));
    if (actual !== expectedIntegrity) {
      return { status: 'conflict', source: 'tarball', code: 'INTEGRITY_MISMATCH', integrity: actual };
    }
    return { status: 'verified', name, version, integrity: actual, byteLength };
  } catch (error) {
    const failure = readFailure(error);
    if (error instanceof ByteStreamError && (error.code === 'LENGTH_SHORT' || error.code === 'LENGTH_LONG')) {
      return { status: 'conflict', source: 'tarball', code: 'LENGTH_MISMATCH',
        ...(failure.cleanup && { cleanup: failure.cleanup }) };
    }
    return failure;
  } finally {
    hash.destroy();
  }
}
