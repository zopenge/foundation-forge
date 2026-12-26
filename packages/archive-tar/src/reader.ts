import { setImmediate } from 'node:timers/promises';
import { TarArchiveError } from './contracts.js';

export function assertLimit(actual: number, limit: number) {
  if (actual > limit) throw new TarArchiveError('LIMIT_EXCEEDED');
}

export function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw new TarArchiveError('ABORTED', signal.reason);
}

function assertZeros(chunk: Uint8Array) {
  if (chunk.some(byte => byte !== 0)) throw new TarArchiveError('INVALID_TAR');
}

/** 只暂存一个输入块。先计量解压器交付的所有字节，再将内容交给成员解析器。 */
export class TarReader {
  private readonly source: AsyncIterator<Uint8Array>;
  private chunk: Uint8Array = new Uint8Array();
  private consumed = 0;
  private nextYield = 1024 ** 2;
  private total = 0;

  constructor(source: AsyncIterable<Uint8Array>, private readonly maximum: number, private readonly signal?: AbortSignal) {
    this.source = source[Symbol.asyncIterator]();
  }

  private async advance(): Promise<boolean> {
    while (!this.chunk.length) {
      const next = await this.source.next();
      if (next.done) return false;
      this.total += next.value.length;
      assertLimit(this.total, this.maximum);
      this.chunk = next.value;
    }
    return true;
  }

  async consume(count: number, receive: (chunk: Uint8Array) => void) {
    while (count > 0) {
      if (this.consumed >= this.nextYield) {
        await setImmediate();
        this.nextYield += 1024 ** 2;
      }
      checkSignal(this.signal);
      if (!await this.advance()) throw new TarArchiveError('INVALID_TAR');
      const size = Math.min(count, this.chunk.length, 64 * 1024);
      receive(this.chunk.subarray(0, size));
      this.chunk = this.chunk.subarray(size);
      this.consumed += size;
      count -= size;
    }
  }

  async read(count: number) {
    const output = new Uint8Array(count);
    let offset = 0;
    await this.consume(count, part => { output.set(part, offset); offset += part.length; });
    return output;
  }

  async padding(size: number) {
    await this.consume((512 - size % 512) % 512, assertZeros);
  }

  async finish() {
    // 已遇到第一个空块。第二个空块必需，之后只允许整块零填充。
    await this.consume(512, assertZeros);
    while (await this.advance()) await this.consume(this.chunk.length, assertZeros);
    if (this.total % 512) throw new TarArchiveError('INVALID_TAR');
    return this.total;
  }
}
