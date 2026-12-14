# `@openge/forge-wallet-auth-evm`

根入口基于[钱包挑战](wallet-auth.md)生成 SIWE 消息并验证签名，可在具备标准 Web API 的运行时导入。使用服务端保存的原挑战完成最终核验。

```sh
pnpm add @openge/forge-wallet-auth-evm @openge/forge-wallet-auth
```

## 普通账户

```ts
import type { WalletChallenge, WalletProof } from '@openge/forge-wallet-auth';
import { createEvmWalletMessage, verifyEvmWalletProof } from '@openge/forge-wallet-auth-evm';

export function signingRequest(challenge: WalletChallenge) {
  return { challenge, message: createEvmWalletMessage(challenge) };
}

export function verify(challenge: WalletChallenge, proof: WalletProof, now: Date) {
  return verifyEvmWalletProof({ challenge, proof, now });
}
```

账户使用 `eip155` 命名空间、正安全整数的十进制链 ID 和有效 EVM 地址。本地 HTTP 使用 `localhost` 或 `127.0.0.1`。IPv6 字面量受众不适用于该适配器。生成消息时无效挑战会抛出 `WalletAuthError`。

核验会重新生成消息并比对挑战 ID 与消息全文。默认接受 65 字节签名和 EIP-2098 紧凑签名。成功时 `ok` 为真，返回小写地址。失败按 `code` 区分挑战无效、过期、`challenge-mismatch` 和 `invalid-signature`。

## 合约账户

在可信账户信息要求合约验签时，显式传入 `verifyContractSignature: createErc1271Verifier(readContract)`。该请求只采用合约验证。`readContract` 根据 `chainId` 路由至对应只读 RPC，使用 `to` 与 `data` 执行调用并返回结果字符串。非预期返回值表示验签失败，调用抛错返回 `verification-unavailable`。基础设施失败时保留原挑战，并由调用方判断是否仍在有效期。
