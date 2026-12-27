# 制品与文件安全

这一组 package 从底层路径和完整性原语，逐步组合到 TAR 核验、ZIP、生成物发布和配置包导入。

## 怎么选

| 需求 | 使用 package |
| --- | --- |
| 校验便携相对路径或 Node 根目录包含关系 | [`@openge/forge-path-safety`](path-safety.md) |
| 创建私有子目录、验证目录和指定文件的访问权限及身份 | [`@openge/forge-private-directory`](private-directory.md) |
| 在 Node 中有界读取单个文件，核对打开前后的身份并支持复核 | [`@openge/forge-file-snapshot`](file-snapshot.md) |
| 计算或验证字节与 RFC 8785 规范 JSON 的 SHA-256 和字节长度 | [`@openge/forge-artifact-integrity`](artifact-integrity.md) |
| 按块收发、限制并发和总容量、校验后封存文件 | [`@openge/forge-artifact-transfer`](artifact-transfer.md) |
| 规划 HTTP 续传区间、核对响应头或并发请求并按序交付分段 | [`@openge/forge-artifact-transfer/http`](artifact-transfer.md) |
| 校验归档 entry 路径、类型、数量和展开大小 | [`@openge/forge-archive-safety`](archive-safety.md) |
| 在 Node 中限量核验 TAR/TGZ 完整结构、计算成员摘要并读取指定文件 | [`@openge/forge-archive-tar`](archive-tar.md) |
| 内存中的确定性 ZIP32 编解码与安全检查 | [`@openge/forge-archive-zip`](archive-zip.md) |
| 声明生成物计划、比较快照并安全发布文件 | [`@openge/forge-generated-artifacts`](generated-artifacts.md) |
| 发布不可变对象、回读验证并最后切换指针 | [`@openge/forge-artifact-publish`](artifact-publish.md) |
| 为显式制品后端提供持久占位、操作回执与只观察恢复 | [`artifact-publish` 制品操作](artifact-operations.md) |
| 在明确配置的腾讯 COS 上提供不可变对象存储 | [`@openge/forge-artifact-publish-cos`](artifact-publish-cos.md) |
| 在明确配置的 Cloudflare Pages 项目上传静态资产、创建及观察部署 | [`@openge/forge-artifact-publish-cloudflare-pages`](artifact-publish-cloudflare-pages.md) |
| 创建带 manifest 的确定性配置 ZIP，并在 Node 中预检或导入 | [`@openge/forge-config-bundle`](config-bundle.md) |

## 组合关系

如果已有一个响应体，只需要限制实际读取量或逐块处理，可直接用[有界字节流](../data-formats/byte-stream.md)。若需要将字节写入目标、确认提交状态或验证整个制品，使用制品传输。HTTP Range 入口负责分段。续传时调用方须将已有前缀和后续字节一并纳入整份制品的最终校验。

路径包含检查只判断位置。需要固定本次读取的内容时使用单文件快照，再对返回的字节计算摘要。文件身份复核可以发现被观察到的替换或变化，无法阻止随后发生的写入。

底层原语只负责单一安全或确定性问题；上层 package 显式组合它们。`config-bundle` 负责配置包组合，`artifact-publish` 负责中立对象发布编排，COS Provider 单向依赖发布 Core；这些能力都不负责产品文件选择、Secret 规则或业务配置语义。
