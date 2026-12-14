# `@openge/forge-wallet-auth`

在浏览器和服务端共享钱包账户、挑战、签名请求与证明的类型。根入口提供 `validateWalletChallenge` 和 `WalletAuthError`，协议验签和钱包连接由调用方选择。

```sh
pnpm add @openge/forge-wallet-auth
```

## 校验已签发的挑战

```ts
import { validateWalletChallenge, type WalletChallenge } from '@openge/forge-wallet-auth';

export function checkChallenge(challenge: WalletChallenge, now: Date) {
  const result = validateWalletChallenge(challenge, now);
  return result.ok ? challenge.id : result.code;
}
```

- `id` 标识已保存的挑战，`purpose` 为 `sign-in` 或 `link`。`account` 绑定 `namespace`、`network`、`address`。签发方生成独立随机 `nonce`，格式为 8 至 128 个 ASCII 字母或数字。
- `audience` 是规范化的 HTTPS origin，本地回环地址可用 HTTP。`uri` 须为同源的规范 URL，不带用户名、密码或片段。
- `issuedAt` 和 `expiresAt` 使用 UTC 时间字符串，以 `Z` 结尾。有效区间包含签发时刻，不包含过期时刻。格式错误或尚未生效返回 `invalid-challenge`，到期返回 `expired`。

## 责任边界

上例只检查格式与时间。接收证明时，从可信存储读取原挑战并核对用途和预期受众。`WalletProof` 包含 `challengeId`、`message` 和 `signature`。使用[协议适配器](wallet-auth-evm.md)验证证明，成功后由应用在更新账号或会话的事务内消费挑战。无状态验签可以多次接受同一份有效证明。

`WalletConnector` 的 `connect` 返回账户，`sign` 接受 `WalletSigningRequest` 和可选的取消信号。具体浏览器行为见 [MetaMask](wallet-auth-metamask.md)。
