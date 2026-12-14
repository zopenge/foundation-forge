# 发布工具与生产复核

这一能力域提供可移植的发布机制。具体仓库、分支、检查命令、Vercel 项目与产品验收由消费方配置，基础包不包含消费者名称、域名或业务规则。

| 需求 | 使用 package |
| --- | --- |
| 只读检查 npm 包、版本与标签的可见性，核对实际 tarball 字节与可信摘要 | [`@openge/forge-npm-registry`](npm-registry.md) |
| 固定候选 SHA，通过现有 Git integration 发布并核对生产域名 | [`@openge/forge-release-vercel`](release-vercel.md) |
| 冻结独立 Build Output，暂存生产候选、验收后提升同一部署 | [`@openge/forge-release-vercel`](release-vercel.md#预构建交付) |

Registry 检查依赖有界字节读取，调用方决定是否继续等待。Vercel 发布组合公开的命令执行、进程控制与制品完整性能力。两个包可独立使用，基础原语不依赖发布工具。

Vercel 发布包首版的单消费者阶段例外由维护者明确批准，扩大适用范围时需重新核对独立消费者与契约稳定性。
