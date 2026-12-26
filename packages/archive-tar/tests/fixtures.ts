import { Buffer } from 'node:buffer';

export function member(path: string, content = '', type = '0', prefix = ''): Buffer {
  const body = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(path, 0, 100);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
  header.write('00000000000\0', 136);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar\x0000', 257);
  header.write(prefix, 345, 155);
  const checksum = header.reduce((sum, octet) => sum + octet, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512)]);
}

export function tar(...payloads: Buffer[]) {
  return Buffer.concat([...payloads, Buffer.alloc(1024)]);
}

export function pax(key: string, value: string): string {
  const suffix = ' ' + key + '=' + value + '\n';
  let length = Buffer.byteLength(suffix);
  while (length !== Buffer.byteLength(length + suffix)) length = Buffer.byteLength(length + suffix);
  return length + suffix;
}
