# `@openge/forge-artifact-publish-cloudflare-pages`

根入口提供 Cloudflare Pages Direct Upload 会话，适用于具备 Web API 的 Workers 和 Node.js 环境。应用提供凭据、项目、限额和独立的请求传输。请在受信环境内管理令牌。

```sh
pnpm add @openge/forge-artifact-publish-cloudflare-pages
```

## 只读观察

```ts
import {
  createPagesSession, type PagesSessionOptions, type PagesDeploymentIdentity,
} from '@openge/forge-artifact-publish-cloudflare-pages';

export async function observe(options: PagesSessionOptions, identity: PagesDeploymentIdentity, id: string) {
  const session = createPagesSession(options);
  try {
    return await session.observeDeployment(identity, id);
  } finally {
    const closure = await session.close({ timeoutMilliseconds: 5000 });
    if (closure.status !== 'closed') console.warn(closure);
  }
}
```

`options` 包含 `accountId`、`projectName`、`token`、`limits` 和 `createTransport`。首次请求时创建传输，关闭时核对 `status` 与 `activeRequests`。`unconfirmed` 表示释放尚未确认，应保留原操作结果和关闭信息。请求授权、节流和失败记录可由调用方注入。

## 从资产到部署

1. 用 `project()` 核对目标。`uploadAssets` 接受惰性读取的文件集合，每项提供路径、类型、字节数和 SHA-256。单文件独立处理时使用 `preparePagesAsset` 与 `uploadAsset`。用 `checkAsset` 复核不确定的固定键。
2. 在写入前固定 `publicationId`。预览显式提供分支，生产使用项目实际生产分支。向 `submitDeployment` 传入 `identity`、`manifest` 和 `headers`。返回的是接受的部署 ID，重复创建可触发 `CREATE_ALREADY_ATTEMPTED`。
3. 持有原身份和已知 ID 调用 `observeDeployment`。区分 `absent`、`pending`、`succeeded` 与 `failed`。已接受的 ID 暂时不可见时仍为待定。列表不完整或有歧义时检查 `INVENTORY_INCOMPLETE` 和 `DEPLOYMENT_AMBIGUOUS`。

批次限制按完整 JSON 请求的 UTF-8 字节计量，响应按实际解码字节计量。还需配置文件数、单文件及总量、清单、请求头、分页、请求数和超时上限。`PagesError.code` 提供结构化错误。

结合[制品操作](artifact-operations.md)时，在写入前持久化占位与绑定。结果不明时使用新的观察会话，保留原绑定。单次列表缺失不足以授权重新创建。
