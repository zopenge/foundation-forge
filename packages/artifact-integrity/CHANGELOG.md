# @openge/forge-artifact-integrity

## 0.2.1

### Patch Changes

- Updated dependencies [953effe]
  - @openge/forge-deterministic-json@0.3.0

## 0.2.0

### Minor Changes

- fff6df7: 增加 RFC 8785 规范 JSON 文本与 UTF-8 字节接口，并在完整性包提供异步和 Node 同步的 SHA-256 计算与验证。
  字节接口可接收其他 JavaScript 运行环境生成的 Uint8Array，异步结果的长度与实际参与摘要的快照一致。
- fff6df7: 完整性包新增增量 SHA-256 入口，可分块计算和验证摘要。路径包新增跨平台文件路径校验，供文件系统在读写前检查实际文件名。

### Patch Changes

- Updated dependencies [fff6df7]
  - @openge/forge-deterministic-json@0.2.0

## 0.1.0

### Minor Changes

- 61fa170: Add synchronous byte verification and chunked synchronous file integrity APIs.

## 0.1.0-rc.2

Add synchronous byte verification and chunked synchronous Node.js file
integrity APIs while preserving the existing digest and error contracts.

## 0.1.0-rc.0

Initial release candidate with cross-runtime byte integrity and Node.js file verification.
