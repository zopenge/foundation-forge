---
"@openge/forge-deterministic-json": minor
"@openge/forge-artifact-integrity": minor
---

增加 RFC 8785 规范 JSON 文本与 UTF-8 字节接口，并在完整性包提供异步和 Node 同步的 SHA-256 计算与验证。
字节接口可接收其他 JavaScript 运行环境生成的 Uint8Array，异步结果的长度与实际参与摘要的快照一致。
