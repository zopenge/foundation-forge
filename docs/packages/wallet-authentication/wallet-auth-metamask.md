# `@openge/forge-wallet-auth-metamask`

只导出 `@openge/forge-wallet-auth-metamask/browser`。浏览器通过 EIP-6963 事件发现候选对象，由调用方显式选择要连接的 Provider。

```sh
pnpm add @openge/forge-wallet-auth-metamask
```

```ts
import {
  createMetaMaskWallet, discoverMetaMask, type MetaMaskProvider,
} from '@openge/forge-wallet-auth-metamask/browser';

const candidates = new Map<string, MetaMaskProvider>();
const unsubscribe = discoverMetaMask(window, ({ id, provider }) => {
  candidates.set(id, provider);
});

export async function connectSelected(id: string) {
  const provider = candidates.get(id);
  if (!provider) throw new Error('PROVIDER_REQUIRED');
  const connector = createMetaMaskWallet(provider);
  return { connector, account: await connector.connect() };
}

export function disposeDiscovery() {
  unsubscribe();
  candidates.clear();
}
```

在用户选择后调用 `connectSelected`，退出发现界面时调用 `disposeDiscovery`。声明的标识和 `isMetaMaskProvider` 只能帮助识别候选对象。连接结果用于请求[原始挑战](wallet-auth.md)，收到挑战和消息后调用 `connector.sign({ challenge, message }, signal)`，将证明交给[服务端验签](wallet-auth-evm.md)。

签名前后均检查账户与链。期间账户、网络变化或断开连接会使结果失效。`WalletAuthError.code` 可区分 `account-changed`、`wallet-rejected`、`wallet-unavailable`、`invalid-signature` 与 `cancelled`。取消只结束本次等待，钱包界面可能仍在显示。

`createMetaMaskDeepLink(target)` 接受无凭据和片段的 HTTPS URL。入口只负责生成链接，应用负责目标可信性及跨设备交接。
