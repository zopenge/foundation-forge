---
'@openge/forge-archive-safety': minor
'@openge/forge-archive-zip': minor
---

归档检查新增单条展开大小限制，拒绝可移植文件名冲突及大小写、目录与文件歧义。ZIP32 读取在展开前校验索引、局部记录、描述符和跨度，按实际输出核对限额、预期长度和 CRC。新增异步解码和展开前的元数据校验入口，编码支持按条目选择 store 或 deflate。
