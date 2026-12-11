import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PagesError } from './contracts.js';
import type { PagesAssetSource, PagesLimits, PagesPreparedAsset } from './contracts.js';
import { assetKeyPattern, checkAssetPath, encoder, maxAssetBytes } from './validation.js';

const wires = new WeakMap<PagesPreparedAsset, string>();
const contentTypePattern = /^[\x20-\x7e]{1,256}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

function hashAsset(path: string, bytes: Uint8Array, keepValue: boolean) {
  const basename = path.slice(path.lastIndexOf('/') + 1);
  const dot = basename.lastIndexOf('.');
  const hash = blake3.create({ dkLen: 16 });
  const values: string[] = [];
  // 每个非末尾分片由完整的三字节组组成，拼接不会生成中间填充。
  for (let offset = 0; offset < bytes.length; offset += 6144) {
    const encoded = btoa(String.fromCharCode(...bytes.subarray(offset, offset + 6144)));
    hash.update(encoder.encode(encoded));
    if (keepValue) values.push(encoded);
  }
  if (dot > 0) hash.update(encoder.encode(basename.slice(dot + 1)));
  return { key: bytesToHex(hash.digest()), value: values.join('') };
}

function validateAsset(path: string, byteLength: number, contentType?: string): void {
  checkAssetPath(path);
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > maxAssetBytes) throw new PagesError('ASSET_LIMIT');
  if (contentType !== undefined && (typeof contentType !== 'string' || !contentTypePattern.test(contentType))) {
    throw new PagesError('INPUT_INVALID');
  }
}

export function pagesAssetKey(path: string, bytes: Uint8Array): string {
  validateAsset(path, bytes.byteLength);
  return hashAsset(path, bytes, false).key;
}

function assetWire(key: string, contentType: string, value: string): string {
  return JSON.stringify({ key, value, metadata: { contentType }, base64: true });
}

export function preparePagesAsset(path: string, contentType: string, bytes: Uint8Array): PagesPreparedAsset {
  if (typeof contentType !== 'string') throw new PagesError('INPUT_INVALID');
  validateAsset(path, bytes.byteLength, contentType);
  const { key, value } = hashAsset(path, bytes, true);
  const asset = Object.freeze({ key, byteLength: bytes.byteLength });
  wires.set(asset, assetWire(key, contentType, value));
  return asset;
}

export function pagesAssetIndexBody(key: string): string {
  if (!assetKeyPattern.test(key)) throw new PagesError('INPUT_INVALID');
  return JSON.stringify({ hashes: [key] });
}

type SendUpload = (body: string, count: number) => Promise<void>;
type SendIndex = (keys: readonly string[]) => Promise<void>;
type AssetLimits = Pick<PagesLimits, 'maxFiles' | 'maxFileBytes' | 'maxTotalBytes' | 'maxBatchBytes'>;

function checkAssetSize(byteLength: number, limits: AssetLimits): void {
  if (byteLength > limits.maxFileBytes || byteLength > limits.maxTotalBytes) throw new PagesError('ASSET_LIMIT');
}

export async function uploadPreparedAsset(asset: PagesPreparedAsset, limits: AssetLimits,
  upload: SendUpload, register: SendIndex): Promise<void> {
  const wire = wires.get(asset);
  if (wire === undefined) throw new PagesError('INPUT_INVALID');
  checkAssetSize(asset.byteLength, limits);
  if (wire.length + 2 > limits.maxBatchBytes) throw new PagesError('ASSET_LIMIT');
  await upload('[' + wire + ']', 1);
  await register([asset.key]);
}

function snapshotFiles(input: readonly PagesAssetSource[], limits: AssetLimits) {
  if (!Array.isArray(input) || input.length < 1 || input.length > limits.maxFiles) throw new PagesError('ASSET_LIMIT');
  const seen = new Set<string>();
  let total = 0;
  return Array.from(input, source => {
    const { path, byteLength, contentType, sha256, read } = source;
    if (typeof contentType !== 'string' || typeof read !== 'function' || !sha256Pattern.test(sha256)) {
      throw new PagesError('INPUT_INVALID');
    }
    validateAsset(path, byteLength, contentType);
    if (seen.has(path)) throw new PagesError('ASSET_PATH_INVALID');
    seen.add(path);
    total += byteLength;
    checkAssetSize(byteLength, limits);
    const wireLength = assetWire('0'.repeat(32), contentType, '').length + Math.ceil(byteLength / 3) * 4;
    if (wireLength + 2 > limits.maxBatchBytes || total > limits.maxTotalBytes) throw new PagesError('ASSET_LIMIT');
    return { path, byteLength, contentType, sha256, read: (signal: AbortSignal) => read.call(source, signal), wireLength };
  });
}

export async function uploadAssetSources(input: readonly PagesAssetSource[], limits: AssetLimits, signal: AbortSignal,
  upload: SendUpload, register: SendIndex): Promise<Readonly<Record<string, string>>> {
  const files = snapshotFiles(input, limits);
  const manifest: Record<string, string> = {};
  const keys = new Map<string, { readonly sha256: string; readonly contentType: string }>();
  let batch: string[] = [];
  let batchBytes = 2;
  async function flush() {
    if (!batch.length) return;
    await upload('[' + batch.join(',') + ']', batch.length);
    batch = [];
    batchBytes = 2;
  }
  for (const file of files) {
    signal.throwIfAborted();
    if (batchBytes + file.wireLength + (batch.length ? 1 : 0) > limits.maxBatchBytes) await flush();
    const bytes = await file.read(signal);
    signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== file.byteLength) throw new PagesError('ASSET_LIMIT');
    const { key, value } = hashAsset(file.path, bytes, true);
    manifest['/' + file.path] = key;
    const previous = keys.get(key);
    if (previous) {
      if (previous.contentType !== file.contentType || previous.sha256 !== file.sha256) throw new PagesError('ASSET_KEY_CONFLICT');
      continue;
    }
    keys.set(key, { sha256: file.sha256, contentType: file.contentType });
    if (batch.length) batchBytes += 1;
    batch.push(assetWire(key, file.contentType, value));
    batchBytes += file.wireLength;
  }
  await flush();
  // 索引也使用响应前的批次预算，较大清单分段登记。
  const indexKeysPerBatch = Math.floor((limits.maxBatchBytes - 12) / 35);
  const acceptedKeys = [...keys.keys()];
  for (let offset = 0; offset < acceptedKeys.length; offset += indexKeysPerBatch) {
    await register(acceptedKeys.slice(offset, offset + indexKeysPerBatch));
  }
  return Object.freeze(manifest);
}
