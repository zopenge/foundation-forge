---
"@openge/forge-artifact-transfer": minor
---

`/http` 新增独立的绝对字节区间计算和响应头校验，支持预期强 ETag。分片来源可从非零偏移开始，按剩余分片校验摘要并有序交付，默认仍从零开始。
