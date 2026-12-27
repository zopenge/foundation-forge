import { randomInt } from 'node:crypto';
import { LoopbackListenError, type LoopbackBinding, type LoopbackListenOptions, type LoopbackServer } from './contracts.js';

const host = '127.0.0.1';
const binding = new WeakSet<LoopbackServer>();

// 只在自动模式下选端口，默认不会重复刚刚尝试过的候选。
function dynamicPort(tried: Set<number>) {
  let port = randomInt(49152, 65536);
  while (tried.has(port)) port = port === 65535 ? 49152 : port + 1;
  tried.add(port);
  return port;
}

function bind(server: LoopbackServer, port: number, exclusive: boolean): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const detach = () => {
      server.off('listening', ready);
      server.off('error', failed);
    };
    const ready = () => { detach(); resolve(); };
    const failed = (error: unknown) => { detach(); reject(error); };
    server.once('listening', ready);
    server.once('error', failed);
    try { server.listen({ host, port, exclusive }); }
    catch (error) { failed(error); }
  });
}

export async function listenLoopback(
  server: LoopbackServer, options: LoopbackListenOptions = {},
): Promise<LoopbackBinding> {
  const { port: requested = 0, maxAttempts = 16, exclusive = false, signal, choosePort,
    retryOn = ['EADDRINUSE'] } = options;
  if (!Number.isInteger(requested) || requested < 0 || requested > 65535 ||
    !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 16384 ||
    typeof exclusive !== 'boolean' || (choosePort !== undefined && typeof choosePort !== 'function') ||
    !Array.isArray(retryOn) || retryOn.some(code => code !== 'EADDRINUSE' && code !== 'EACCES')) {
    throw new LoopbackListenError('INVALID_OPTIONS');
  }
  if (server.listening || binding.has(server)) throw new LoopbackListenError('ALREADY_LISTENING');
  const retry = new Set<string>(retryOn);
  const tried = new Set<number>();
  binding.add(server);
  try {
    for (let attempts = 1; ; attempts++) {
      if (signal?.aborted) throw new LoopbackListenError('ABORTED', attempts - 1, undefined, signal.reason);
      let port: number;
      try { port = requested || (choosePort ? choosePort() : dynamicPort(tried)); }
      catch (cause) { throw new LoopbackListenError('INVALID_OPTIONS', attempts - 1, undefined, cause); }
      if (!Number.isInteger(port) || (!requested && port < 49152) || port > 65535) {
        throw new LoopbackListenError('INVALID_OPTIONS', attempts - 1);
      }
      if (signal?.aborted) throw new LoopbackListenError('ABORTED', attempts - 1, port, signal.reason);
      try { await bind(server, port, exclusive); }
      catch (cause) {
        if (signal?.aborted) throw new LoopbackListenError('ABORTED', attempts, port, signal.reason);
        const failure = new LoopbackListenError('BIND_FAILED', attempts, port, cause);
        if (requested || attempts >= maxAttempts || !failure.systemCode || !retry.has(failure.systemCode)) throw failure;
        continue;
      }
      // 等本次 listen 有明确结果再交接。取消和成功相遇时，由这里回收刚绑定的监听器。
      if (!signal?.aborted) return { host, port, attempts };
      try {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      } catch (cause) {
        throw new LoopbackListenError('CLOSE_FAILED', attempts, port, cause);
      }
      throw new LoopbackListenError('ABORTED', attempts, port, signal.reason);
    }
  } finally {
    binding.delete(server);
  }
}
