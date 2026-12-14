# `@openge/forge-artifact-integrity`

跨运行时的字节与 RFC 8785 规范 JSON 完整性校验，以及显式的 Node.js 文件 SHA-256/长度验证。

## 什么时候使用

适合需要验证下载结果、缓存内容、生成物或配置条目的字节长度与 SHA-256，但不希望把下载、来源或业务身份规则耦合进校验层的场景。

## 安装

```sh
pnpm add @openge/forge-artifact-integrity
```

## 可用入口

- `@openge/forge-artifact-integrity`：基于 Web Crypto 的字节计算与验证。
- `@openge/forge-artifact-integrity/node`：Node.js 文件流、同步文件和同步字节 API。
- `@openge/forge-artifact-integrity/stream` 提供跨运行时的增量 SHA-256。根入口继续使用 Web Crypto。

## 核心能力

- `calculateBytesIntegrity` / `verifyBytesIntegrity`：异步字节完整性。
- `calculateFileIntegrity` / `verifyFileIntegrity`：可取消的异步普通文件校验。
- `calculateBytesIntegritySync` / `verifyBytesIntegritySync`：同步字节校验。
- `calculateCanonicalJsonIntegrity(value)` 与 `verifyCanonicalJsonIntegrity(value, expected)` 在根入口异步计算、验证规范 JSON 的完整性。`./node` 导出相应的 `calculateCanonicalJsonIntegritySync` 和 `verifyCanonicalJsonIntegritySync`。
- `calculateFileIntegritySync` / `verifyFileIntegritySync`：同步分块文件校验。
- 统一解析和规范化 SHA-256 digest，并使用结构化 `ArtifactIntegrityError`。

## 快速使用

```ts
import { verifyBytesIntegrity, type ArtifactIntegrity } from '@openge/forge-artifact-integrity';
import { verifyFileIntegrity } from '@openge/forge-artifact-integrity/node';

export async function verifyCopy(bytes: Uint8Array, file: string, expected: ArtifactIntegrity) {
  await verifyBytesIntegrity(bytes, expected);
  await verifyFileIntegrity(file, expected);
}
```

## 行为与限制

Node 文件 API 拒绝 symlink 和非普通文件。下载、凭据、缓存、制品来源、签名信任以及“这个 digest 属于谁”的业务身份规则都不属于本包。

JSON 方法返回同一份 `ArtifactIntegrity` 契约。`byteLength` 按规范 UTF-8 字节计数，`sha256` 为 64 位小写十六进制。校验同时比较两个字段。输入超出 JSON 契约时会收到序列化层带路径的 `DeterministicJsonError`，长度或摘要不符时会收到 `INTEGRITY_MISMATCH`。[规范 JSON 输入与字节](../data-formats/deterministic-json.md)

字节接口也接受其他窗口或 JavaScript 运行环境创建的 `Uint8Array`。异步方法在等待 Web Crypto 前复制输入，缓冲区随后转移时，返回长度和摘要仍对应同一份快照。

`createArtifactIntegrityAccumulator(expected?)` 接收可选期望值的快照。按顺序调用 `update(bytes)`，最后以 `finish()` 获得实际长度和摘要。重复结束返回同一结果，结束后写入会得到 `ACCUMULATOR_CLOSED`。`asArtifactByteView(value)` 验证真实字节视图并读出内部偏移和长度，返回与输入共享存储的当前运行环境视图。需要跨异步操作保留内容时，由调用方复制。

## 与其他 Foundation Forge 包的关系

[`forge-config-bundle`](config-bundle.md) 使用它验证 manifest 中的大小和 SHA-256；路径安全由 [`forge-path-safety`](path-safety.md) 单独负责。
