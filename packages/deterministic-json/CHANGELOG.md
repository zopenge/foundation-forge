# @openge/forge-deterministic-json

## 0.3.0

### Minor Changes

- 953effe: 新增原文 JSON 解析与重复键诊断。仓库策略输入复用相同检查，拒绝非有限数值和超过 64 层的嵌套。

## 0.2.0

### Minor Changes

- fff6df7: 增加 RFC 8785 规范 JSON 文本与 UTF-8 字节接口，并在完整性包提供异步和 Node 同步的 SHA-256 计算与验证。
  字节接口可接收其他 JavaScript 运行环境生成的 Uint8Array，异步结果的长度与实际参与摘要的快照一致。

## 0.1.0

### Minor Changes

- aae44f3: 新增 `cloneJsonValue`，在保留对象枚举顺序的同时执行严格 JSON 校验并生成独立快照。
  修复 `__proto__` 自有数据键在克隆和排序时丢失或改变对象原型的问题，并补齐真实包消费验证。

## 0.1.0-rc.0

Initial release candidate with strict deterministic JSON validation and serialization.
