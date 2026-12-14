# `@openge/forge-payment-verification-evm`

根入口提供 `createEvmNativePaymentVerifier`，适用于 EVM 顶层原生资产转账，不解析代币日志或内部调用。支持具备所需 Web API 的运行时，调用方显式注入可信的只读 RPC。

```sh
pnpm add @openge/forge-payment-verification-evm @openge/forge-payment-verification
```

```ts
import { createEvmNativePaymentVerifier, type EvmNativePaymentVerifierOptions }
  from '@openge/forge-payment-verification-evm';
import type { PaymentVerificationRequest } from '@openge/forge-payment-verification';

export function inspectTransfer(rpc: EvmNativePaymentVerifierOptions['rpc'],
  request: PaymentVerificationRequest, signal: AbortSignal) {
  const verifier = createEvmNativePaymentVerifier({ rpc });
  return verifier.verify(request, { signal });
}
```

`rpc` 接受 `method`、`params` 和可选的 `signal`，返回 RPC 的结果值。调用方提供网络配置和期限。使用取消时运行环境需支持 `AbortSignal.any`。

## 协议约束

[中立请求](payment-verification.md)的网络为 `eip155:<chainId>`。交易哈希和引用都是带 `0x` 前缀的 32 字节十六进制值，交易输入必须完整等于引用。双方是不同的非零 20 字节地址，金额不超过 uint256。

核验器检查链 ID、交易、回执和规范区块内的交易位置，沿父区块哈希核实确认深度，再复核链 ID。成功证据增加 `blockHash`、十进制字符串 `blockNumber` 和 `confirmations`。后者是已验证的最少确认数。

交易或回执尚不可见、区块位置未确认或确认不足可返回 `pending`。条件不匹配或交易回退返回 `rejected`。异常 RPC 数据、调用失败、链在核验中改变或取消返回 `unavailable`，取消原因是 `aborted`。结果只反映本次观察，链重组后的对账由调用方负责。
