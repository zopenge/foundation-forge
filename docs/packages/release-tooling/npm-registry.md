# npm 注册表只读查询与归档校验

`@openge/forge-npm-registry` 用于核对指定注册表中的包、版本、标签和归档字节。根入口使用 Web Fetch 和字节流，调用示例见[英文 README](../../../packages/npm-registry/README.md)。调用方提供注册表、Fetch 实现、包身份和可信摘要，负责选择版本、设定期限、判断传播进度以及决定是否发布。

## 最小调用

根入口可在提供 Fetch 和 Web Streams 的 Node.js 或浏览器环境导入。浏览器还受注册表跨域策略约束。

```sh
pnpm add @openge/forge-npm-registry
```

```ts
import { readNpmPackageMetadata, inspectNpmVersion } from '@openge/forge-npm-registry';

export async function inspect(registry: string, name: string, version: string, signal: AbortSignal) {
  const result = await readNpmPackageMetadata({ registry, name, fetch, signal });
  return inspectNpmVersion({ result, version });
}
```

## 读取注册表

`readNpmPackageMetadata` 每次只发出一次 GET。默认请求完整文档，传入 `format: 'abbreviated'` 可单独读取安装元数据。两份文档的可见时间可能不同，调用方可分别核对。解码后的元数据默认上限为 8 MiB，使用正安全整数 `maxBytes` 调整。

- `found` 表示包名符合预期、版本映射和可选标签映射有效。单个版本记录仍需检查。
- `absent` 仅表示该注册表直接返回包级 404。它只反映本次查询，不能授权首次发布。
- `unknown` 表示无法确认，包括身份异常、无效文档、重定向、其他 HTTP 错误、超限和取消。结果携带结构化 `code`，适用时提供 `httpStatus`。清理失败的 404 也归为未知。

## 观察版本传播

`inspectNpmVersion({ result, version, tag?, expectedIntegrity? })` 不访问网络。它保留包级 `absent` 和 `unknown`，对可见包检查指定的精确版本。有效结果中的 `matchingTags` 按名称排序，列出所有指向目标版本的标签。指定标签存在时，`tagVersion` 给出它实际指向的版本。

| 状态 | 观察结果 |
| --- | --- |
| `version_missing` | 版本记录不可见，也没有标签指向它。 |
| `tag_first` | 至少一个标签已指向目标版本，版本记录尚不可见。 |
| `present` | 版本记录有效，调用方未提供期望摘要。 |
| `integrity_match` | 注册表声明与期望摘要相符，归档字节仍待下载核验。 |
| `conflict` | 已有版本声明了不同的摘要。 |
| `unknown` | 参数、版本身份、摘要或归档地址无效。 |

标签与摘要是独立证据。若需确认某个标签已传播，应单独比较 `tagVersion` 和目标版本。此包不选取最新版本、不更新标签、不重试、不编排批次。

## 核验真实归档

`verifyNpmTarball` 再次校验包名、版本、归档地址及元数据摘要。只接受规范的单个 SHA-512 SRI，调用方应使用独立可信来源的 `expectedIntegrity`。若期望值也来自本次注册表查询，校验只能证明下载内容与注册表声明一致。

下载地址严格匹配 `<registry>/<name>/-/<unscoped-name>-<version>.tgz`。带作用域的包在目录中保留作用域，文件名省略作用域。请求目标由显式参数构造，不采用任意元数据链接。注册表须使用规范 HTTPS 基址，可带路径前缀。HTTP 仅允许 `127.0.0.1` 和 `[::1]`。拒绝凭据、查询参数、片段、非规范路径和重定向。注入的 Fetch 须遵守凭据省略、手动重定向和取消信号。

归档按块计算 SHA-512，必须读到 EOF。正安全整数 `maxBytes` 必填，可另给预算内的正安全整数 `expectedBytes`。长度均针对 Fetch 完成 HTTP 内容解码后交付的归档字节。校验不解包、不核对内部清单或来源证明。

- `verified` 给出包名、版本、实测字节数和摘要。只有非空归档的完整字节通过校验才能返回此状态。
- `conflict` 通过 `source` 区分元数据摘要冲突和下载内容冲突。元数据冲突会阻止下载。空归档和准确长度不符均返回长度冲突。
- `unknown` 包括归档 404、超过预算、读取异常和取消。提前退出时会尝试取消并释放读取器，无法确认清理时附带 `cleanup: 'unverified'`。
