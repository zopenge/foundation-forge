# @openge/forge-loopback-listener

在 Node.js 22.14 及以上版本为已有 TCP 或 HTTP 服务器绑定 `127.0.0.1`。根入口为 ESM。每次尝试直接使用实际服务器，避免探测后释放端口造成的竞争。

```sh
pnpm add @openge/forge-loopback-listener
```

```ts
import { createServer } from 'node:http';
import { listenLoopback } from '@openge/forge-loopback-listener';

const server = createServer((_request, response) => response.end('ok'));
const { host, port, attempts } = await listenLoopback(server, { maxAttempts: 8 });
try {
  const response = await fetch(`http://${host}:${port}/`);
  console.log(attempts, await response.text());
} finally {
  await new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
}
```

## 选择端口

- 指定 `port` 为 1 到 65535 时只尝试该端口一次。缺省或传 0 时在 49152 到 65535 中随机选取未尝试的端口。`choosePort` 可自定义候选，须返回该范围内的整数，重复候选也消耗次数。
- 自动模式默认至多尝试 16 次。`maxAttempts` 允许 1 到 16384，含首次。`retryOn` 默认仅含 `EADDRINUSE`，可显式加入 `EACCES` 或用空数组关闭重试。`exclusive` 默认关闭，原样交给 Node。
- 传入尚未监听的服务器，在等待绑定时避免其他代码并行调用它的 `listen` 或 `close`。成功后调用方负责处理后续错误、连接及关闭。启动多个服务器时，后续失败仍需关闭已成功交接的服务器。

## 取消与失败

`signal` 只管理本次获取。绑定途中取消会等待本次尝试结束，若已经成功则先等待关闭。关闭等待时间取决于服务器的活跃连接。成功返回后再取消不会关闭服务。

`LoopbackListenError` 含 `code` 和已尝试次数 `attempts`，可用时提供 `port`、`systemCode` 和 `cause`。区分 `INVALID_OPTIONS`、`ALREADY_LISTENING`、`BIND_FAILED`、`ABORTED` 与 `CLOSE_FAILED`。最后一种表示取消后关闭未获确认，调用方须核对服务器状态。
