# @openge/forge-artifact-transfer

## 0.3.0

### Minor Changes

- 260a22f: `/http` 新增独立的绝对字节区间计算和响应头校验，支持预期强 ETag。分片来源可从非零偏移开始，按剩余分片校验摘要并有序交付，默认仍从零开始。

## 0.2.0

### Minor Changes

- 953effe: 新增显式 HTTP Range 数据源，限制并发与缓冲字节，按序交付通过区间、长度和可选分片摘要核验的字节。

### Patch Changes

- @openge/forge-artifact-integrity@0.2.1

## 0.1.0

### Patch Changes

- 566915c: 发布流式制品传输入口，支持显式字节与并发上限、SHA-256 校验和 Node 持久暂存。
