# @openge/forge-loopback-listener

Bind a caller-owned Node.js TCP or HTTP server directly to IPv4 loopback. Requires Node.js 22.14 or later.

```js
import { createServer } from 'node:http';
import { listenLoopback } from '@openge/forge-loopback-listener';

const server = createServer((_request, response) => response.end('ok'));
const { host, port } = await listenLoopback(server, { maxAttempts: 8 });
try {
  const response = await fetch(`http://${host}:${port}/`);
  console.log(await response.text());
} finally {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
```

An explicit port from 1 to 65535 gets one attempt. Omit the port or pass zero for up to 16 attempts by default. Automatic selection uses distinct candidates in 49152–65535. A custom `choosePort` must return a candidate in this range. Only `EADDRINUSE` is retried by default. Use `retryOn` to opt into `EACCES` or disable retries with an empty array. The `exclusive` option is forwarded to the server.

Pass an idle server and avoid concurrent changes to it. An optional `signal` cancels acquisition. A pending bind is allowed to finish so a late success can be closed. Once acquired, the caller owns error handling, active connections and shutdown. Check `LoopbackListenError.code`, `attempts`, `port`, `systemCode` and `cause` on failure. A `CLOSE_FAILED` error requires the caller to check the server state.
