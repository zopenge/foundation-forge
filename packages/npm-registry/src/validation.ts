import type { NpmPackageMetadata, NpmRegistryUnknown, NpmVersionMetadata } from './contracts.js';

export function validName(value: string): boolean {
  return typeof value === 'string' && value.length <= 214 && /^(?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*$/u.test(value);
}

export function validLimit(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function registryBase(value: string): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return;
  const url = new URL(value);
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) return;
  if (!/^\/(?:[\w.~-]+\/)*[\w.~-]*$/u.test(url.pathname)) return;
  // 只接受规范基址，禁止凭据、查询、片段以及解析后发生变化的路径。
  const base = url.origin + url.pathname.replace(/\/$/u, '');
  return value === base || value === base + '/' ? base : undefined;
}

export function validTag(value: string): boolean {
  return typeof value === 'string' && /^[\w.-]+$/u.test(value);
}

export function validVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 &&
    /^\d+\.\d+\.\d+(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/u.test(value);
}

export function validIntegrity(value: unknown): value is string {
  // 64 字节的单个 SHA-512 摘要使用规范的 Base64 填充。
  return typeof value === 'string' && /^sha512-[a-zA-Z0-9+/]{85}[AQgw]==$/u.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validPackage(value: unknown, name: string): value is NpmPackageMetadata {
  if (!isRecord(value) || value.name !== name || !isRecord(value.versions)) return false;
  const tags = value['dist-tags'];
  return tags === undefined ||
    (isRecord(tags) && Object.entries(tags).every(([tag, version]) => validTag(tag) && validVersion(version)));
}

function validEntry(value: unknown, name: string, version: string): value is NpmVersionMetadata {
  return isRecord(value) && value.name === name && value.version === version && isRecord(value.dist) &&
    validIntegrity(value.dist.integrity) && typeof value.dist.tarball === 'string';
}

export function checkEntry(
  registry: string, name: string, version: string, value: unknown,
): NpmRegistryUnknown | { status: 'valid'; versionMetadata: NpmVersionMetadata; url: string } {
  if (!validEntry(value, name, version)) return { status: 'unknown', code: 'INVALID_METADATA' };
  // 下载目标只从调用方明确给出的基址和身份推导，不跟随元数据中的任意链接。
  const filename = name.slice(name.indexOf('/') + 1) + '-' + version + '.tgz';
  const url = registry + '/' + name + '/-/' + filename;
  if (value.dist.tarball !== url) return { status: 'unknown', code: 'INVALID_TARBALL_URL' };
  return { status: 'valid', versionMetadata: value, url };
}
