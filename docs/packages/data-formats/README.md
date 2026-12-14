# 数据格式与流式协议

这一组 package 处理确定性数据表示、有界字节消费和增量文本协议。传输、持久化和业务含义由消费者负责。

## 怎么选

| 需求 | 使用 package |
| --- | --- |
| 在 JSON 原文中检测重复键、校验值、确定性格式化、生成 RFC 8785 规范 UTF-8 字节 | [`@openge/forge-deterministic-json`](deterministic-json.md) |
| 按字节预算收集或逐块读取 Web 流及异步迭代器 | [`@openge/forge-byte-stream`](byte-stream.md) |
| 在任意字节 chunk 上增量编码/解析 JSON Lines | [`@openge/forge-json-lines`](json-lines.md) |
| 在任意字节 chunk 上增量编码/解析 Server-Sent Events | [`@openge/forge-server-sent-events`](server-sent-events.md) |

读取单份 JSON 响应时，先按[实际字节数限制读取](byte-stream.md)，再严格解码 UTF-8，将原文交给 [`parseJsonWithUniqueKeys`](deterministic-json.md)。逐行、逐事件的长连接应使用各自的增量解码器。这一组 package 都可跨运行时使用。
