import {
  listenLoopback, type LoopbackServer, type LoopbackBinding, type LoopbackListenOptions,
} from '@openge/forge-loopback-listener';

declare const server: LoopbackServer;
const options: LoopbackListenOptions = { retryOn: ['EADDRINUSE'], port: 0, maxAttempts: 4 };
const result: Promise<LoopbackBinding> = listenLoopback(server, options);
export { result };
