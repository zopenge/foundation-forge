# 数据格式与流式协议

这一组 package 处理确定性数据表示、有界字节消费和增量文本协议。传输、持久化和业务含义由消费者负责。

## 怎么选

| 需求 | 使用 package |
| --- | --- |
| 严格校验 JSON、确定性格式化、生成 RFC 8785 规范 UTF-8 字节 | [`@openge/forge-deterministic-json`](deterministic-json.md) |
| 按字节预算收集或逐块读取 Web 流及异步迭代器 | [`@openge/forge-byte-stream`](byte-stream.md) |
| 在任意字节 chunk 上增量编码/解析 JSON Lines | [`@openge/forge-json-lines`](json-lines.md) |
| 在任意字节 chunk 上增量编码/解析 Server-Sent Events | [`@openge/forge-server-sent-events`](server-sent-events.md) |

这一组 package 都是 runtime-neutral。
