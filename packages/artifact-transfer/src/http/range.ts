import { ArtifactTransferError } from '../contracts.js';
import type { HttpRangeOptions, HttpRangePlan, HttpRangeResponse } from './contracts.js';

function checkBounds(total: number, start: number, size: number): void {
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(start) || start < 0 || start > total
    || !Number.isSafeInteger(size) || size < 1) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
}

export function planHttpRange(options: HttpRangeOptions): HttpRangePlan | undefined {
  if (!options) throw new ArtifactTransferError('INVALID_OPTIONS');
  const { byteLength: totalBytes, startOffset: start = 0, segmentBytes } = options;
  checkBounds(totalBytes, start, segmentBytes);
  if (start === totalBytes) return undefined;
  const length = Math.min(segmentBytes, totalBytes - start);
  const end = start + length - 1;
  return { start, end, length, totalBytes, range: `bytes=${start}-${end}` };
}

export function checkExpectedETag(value: string | undefined): void {
  // 强实体标签的双引号也是比较内容。标签内只允许 RFC 9110 的 etagc 字节。
  if (value !== undefined && (typeof value !== 'string' || !/^"[!#-~\u0080-\u00ff]*"$/u.test(value))) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
}

export function assertHttpRangeResponse(plan: HttpRangePlan, response: HttpRangeResponse, expectedETag?: string): void {
  if (!plan) throw new ArtifactTransferError('INVALID_OPTIONS');
  const { start, end, length, totalBytes, range } = plan;
  checkBounds(totalBytes, start, length);
  if (length > totalBytes - start || end !== start + length - 1 || range !== `bytes=${start}-${end}`) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  checkExpectedETag(expectedETag);
  try {
    const { status, headers } = response;
    const declared = headers.get('content-length');
    const encoding = headers.get('content-encoding');
    if (status === 206 && headers.get('content-range')?.toLowerCase() === `bytes ${start}-${end}/${totalBytes}`
      && (declared === null || (/^\d+$/u.test(declared) && Number(declared) === length))
      && (encoding === null || encoding.toLowerCase() === 'identity')
      && (expectedETag === undefined || headers.get('etag') === expectedETag)) return;
  } catch {
    // 读取响应头时适配器也可能抛出含凭据的异常，统一按来源失败处理。
  }
  throw new ArtifactTransferError('SOURCE_FAILED');
}
