# `@openge/forge-deterministic-json`

严格 JSON 校验、确定性格式化和 RFC 8785 规范序列化，运行时只使用标准 JavaScript API。

## 什么时候使用

适合需要稳定文本输出、可重复构建、可比较配置或摘要输入的场景。它只接受语义明确的 JSON 数据，主动拒绝 JavaScript 中会造成不确定结果的值。

签名或内容身份约定 RFC 8785 时，使用 `stringifyCanonicalJson` 或 `canonicalJsonBytes`。前者返回 JCS 文本，后者返回对应的 UTF-8 字节。[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)

## 安装

```sh
pnpm add @openge/forge-deterministic-json
```

## 可用入口

- `@openge/forge-deterministic-json`：唯一入口，runtime-neutral。

## 核心能力

- `assertJsonValue`：验证严格 JSON 值。
- `cloneJsonValue`：严格校验并返回独立 JSON 副本，保留对象键的枚举顺序和数组顺序，供后续 schema 校验或异步处理复用。
- `sortJsonValue`：递归复制并按 UTF-16 code-unit 顺序排序对象键；数组顺序保持不变。
- `stringifyDeterministicJson`：按稳定顺序序列化，可控制缩进和末尾换行。
- `stringifyCanonicalJson(value)` 与 `canonicalJsonBytes(value)` 按 UTF-16 码元递归排列对象键，保留数组顺序，采用紧凑的 ECMAScript 数值与字符串表示。
- `DeterministicJsonError` 与稳定错误码。

## 快速使用

```ts
import { stringifyDeterministicJson } from '@openge/forge-deterministic-json';

const output = stringifyDeterministicJson(
  { z: 1, a: 2 },
  { space: 2, trailingNewline: true },
);
```

## 行为与限制

循环引用、稀疏数组、访问器、自定义 prototype、`undefined`、`bigint` 和非有限数值都会被拒绝，而不是静默转换。它不负责 schema 校验、摘要计算、文件 I/O 或持久化。

复制接口不会执行 getter 或 `toJSON`。合法的 `__proto__` 自有数据键会完整保留，不改变副本的 prototype；普通对象和 null-prototype 输入均复制为普通 JSON 对象。副本与输入不共享可变对象，但不会自动冻结。

JCS 按字符串顺序输出看起来像整数的键，例如 `"10"` 排在 `"2"` 前。字符串保留原有 Unicode 序列，键名或值中的孤立代理码元会抛出含路径的 `DeterministicJsonError`，错误码为 `INVALID_UNICODE`。输入是已解析的 JavaScript 值；需要识别原文中重复键的调用方须在解析时检查。

## 与其他 Foundation Forge 包的关系

[`forge-repository-context`](../repository-tooling/repository-context.md)、[`forge-workspace-checks`](../workspace-tooling/workspace-checks.md) 和 [`forge-config-bundle`](../artifacts/config-bundle.md) 会在需要稳定 JSON 时复用本包，而不是各自实现序列化规则。
