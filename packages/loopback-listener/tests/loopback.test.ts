import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { connect, type Server } from 'node:net';
import { expect, test } from 'vitest';
import { listenLoopback, type LoopbackListenOptions } from '../src/index.js';

async function release(server: Server) {
  if (server.listening) await new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
}

test('binds the caller server directly, retries a collision and leaves successful listeners with their owner', async () => {
  const first = createServer(), second = createServer();
  const abort = new AbortController();
  try {
    // Windows 可能保留动态范围中的部分端口。只在自动选端口时允许更换被拒绝的候选。
    const retryOn = ['EADDRINUSE', 'EACCES'] as const;
    const held = await listenLoopback(first, { exclusive: true, retryOn });
    expect(held.port).toBeGreaterThanOrEqual(49152);
    expect(held.port).toBeLessThanOrEqual(65535);
    expect(first.address()).toMatchObject({ address: '127.0.0.1', port: held.port });
    await expect(listenLoopback(second, { port: held.port })).rejects.toMatchObject({
      code: 'BIND_FAILED', systemCode: 'EADDRINUSE', attempts: 1, port: held.port,
    });
    expect(second.listening).toBe(false);
    const bound = await listenLoopback(second, { signal: abort.signal, retryOn });
    const socket = connect(bound.port, '127.0.0.1');
    try { await once(socket, 'connect'); } finally { socket.destroy(); }
    abort.abort();
    expect(second.listening).toBe(true);
    await expect(listenLoopback(second)).rejects.toMatchObject({ code: 'ALREADY_LISTENING' });
  } finally {
    await Promise.all([release(first), release(second)]);
  }
});

class Fixture extends EventEmitter {
  listening = false;
  calls: number[] = [];
  closed = 0;
  closeError?: Error;
  constructor(readonly results: readonly string[]) { super(); }
  listen(options: { port: number; host: string }) {
    this.calls.push(options.port);
    const code = this.results[this.calls.length - 1];
    if (code === 'throw') throw new Error('sync');
    queueMicrotask(() => {
      if (code) this.emit('error', Object.assign(new Error(code), { code }));
      else { this.listening = true; this.emit('listening'); }
    });
  }
  close(callback: (error?: Error) => void) {
    this.closed++;
    queueMicrotask(() => { this.listening = false; callback(this.closeError); });
  }
}

test('counts every attempt, limits automatic retries and does not substitute an explicit port', async () => {
  let port = 50000;
  const options: LoopbackListenOptions = { maxAttempts: 2, choosePort: () => ++port };
  const server = new Fixture(['EADDRINUSE']);
  await expect(listenLoopback(server, options)).resolves.toEqual({ port: 50002, host: '127.0.0.1', attempts: 2 });
  expect(server.calls).toEqual([50001, 50002]);
  expect(server.eventNames()).toEqual([]);
  const busy = new Fixture(['EADDRINUSE', 'EADDRINUSE']);
  await expect(listenLoopback(busy, { ...options, choosePort: () => 50003 }))
    .rejects.toMatchObject({ attempts: 2, code: 'BIND_FAILED', systemCode: 'EADDRINUSE' });
  expect(busy.calls).toEqual([50003, 50003]);
  expect(busy.eventNames()).toEqual([]);
  const fixed = new Fixture(['EADDRINUSE']);
  await expect(listenLoopback(fixed, { ...options, port: 8000 })).rejects.toMatchObject({ attempts: 1, port: 8000 });
  expect(fixed.calls).toEqual([8000]);
});

test('only retries explicitly permitted system errors and cleans up on synchronous failure', async () => {
  await expect(listenLoopback(new Fixture(['EACCES']))).rejects.toMatchObject({ systemCode: 'EACCES' });
  await expect(listenLoopback(new Fixture(['EACCES']), { retryOn: ['EACCES'] })).resolves.toMatchObject({ attempts: 2 });
  const denied = new Fixture(['EACCES']);
  await expect(listenLoopback(denied, { port: 50001, retryOn: ['EADDRINUSE', 'EACCES'] }))
    .rejects.toMatchObject({ code: 'BIND_FAILED', attempts: 1, port: 50001, systemCode: 'EACCES' });
  expect(denied.calls).toEqual([50001]);
  const server = new Fixture(['throw']);
  await expect(listenLoopback(server)).rejects.toMatchObject({ code: 'BIND_FAILED', cause: new Error('sync') });
  expect(server.eventNames()).toEqual([]);
});

test.each([{ port: -1 }, { port: 1.1 }, { port: 65536 }, { maxAttempts: 0 },
  { choosePort: () => 8888 }, { choosePort: () => 65536 }])('rejects invalid bind inputs before listen %o', async options => {
  const server = new Fixture([]);
  await expect(listenLoopback(server, options)).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  expect(server.calls).toEqual([]);
});

test('cancellation before bind has no effects, while an in-flight success is closed before rejection', async () => {
  const server = new Fixture([]);
  await expect(listenLoopback(server, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'ABORTED' });
  expect(server.calls).toEqual([]);
  const stop = new AbortController();
  const pending = listenLoopback(server, { signal: stop.signal });
  const other = listenLoopback(server);
  stop.abort();
  await expect(other).rejects.toMatchObject({ code: 'ALREADY_LISTENING' });
  await expect(pending).rejects.toMatchObject({ code: 'ABORTED', attempts: 1 });
  expect(server.closed).toBe(1);
  expect(server.listening).toBe(false);
  expect(server.eventNames()).toEqual([]);
});

test('reports failed close on cancellation without claiming successful cleanup', async () => {
  const server = new Fixture([]);
  server.closeError = new Error('close');
  const stop = new AbortController();
  const pending = listenLoopback(server, { signal: stop.signal });
  stop.abort();
  await expect(pending).rejects.toMatchObject({ code: 'CLOSE_FAILED', cause: server.closeError });
});
