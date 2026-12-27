# 仓库工具

这一组 package 面向代码仓库工具链：先发现文件，再做纯上下文规划、文本质量检查或安全源码快照。

## 怎么选

| 需求 | 使用 package |
| --- | --- |
| 只读获取 Git 文件、变更或 ignore 结果，比较固定目录树及判断提交祖先关系 | [`@openge/forge-repository-files`](repository-files.md) |
| 对候选执行 profile/recipe 校验、上下文选择、影响闭包和预算诊断 | [`@openge/forge-repository-context`](repository-context.md) |
| 按显式路径、事实与依赖解析适用工程规则，并只读检查/交付规则来源 | [`@openge/forge-repository-policy`](repository-policy.md) |
| 检查文本损坏，并可扫描路径或 Git 变更集 | [`@openge/forge-text-integrity`](text-integrity.md) |
| 将 Git 仓库安全打包为可验证、可增量维护的 AI 源码快照 | [`@openge/forge-source-snapshot`](source-snapshot.md) |

`repository-files` 负责 Git 文件发现；`repository-context` 不读取文件；`repository-policy` 只依据调用方声明的路径/事实选择并只读交付规则，不做源码检索；`text-integrity` 的 Node 入口可组合 `repository-files`；`source-snapshot` 组合通用仓库发现、内容完整性与安全发布能力。它们都不拥有具体产品的仓库语义。
