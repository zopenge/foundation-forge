# `@openge/forge-payment-verification`

根入口提供与网络无关的 `PaymentVerifier` 契约和金额格式校验，可在浏览器与服务端使用。具体链上读取见 [EVM 实现](payment-verification-evm.md)。

```sh
pnpm add @openge/forge-payment-verification
```

```ts
import {
  isPositiveAtomicAmount, type PaymentVerifier, type PaymentVerificationRequest,
} from '@openge/forge-payment-verification';

export async function inspect(verifier: PaymentVerifier, request: PaymentVerificationRequest, signal: AbortSignal) {
  if (!isPositiveAtomicAmount(request.amountAtomic)) throw new RangeError('INVALID_AMOUNT');
  return verifier.verify(request, { signal });
}
```

## 输入与结果

请求指定 `transactionId`、`network`、`sender`、`recipient`、`amountAtomic`、`reference` 与 `minimumConfirmations`。金额使用同一最小单位的正十进制整数字符串，不能有前导零、小数或符号。最少确认数由调用方提供，为正安全整数。地址、交易标识和引用的具体格式由 Provider 解释。

| `status` | 可观察结果 |
| --- | --- |
| `verified` | `evidence` 包含匹配的交易、网络、双方地址、金额和引用 |
| `pending` | 证据尚不充分，按 `reason` 判断后续观察条件 |
| `rejected` | 预期或校验条件不满足 |
| `unavailable` | 本次未能完成核验，如 RPC 不可用 |

应用从可信来源取得付款预期，负责消费幂等、重试、业务记录和后续对账。基础契约不会登记凭证已使用。
