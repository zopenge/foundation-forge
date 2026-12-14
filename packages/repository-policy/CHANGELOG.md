# @openge/forge-repository-policy

## 0.1.2

### Patch Changes

- 953effe: 新增原文 JSON 解析与重复键诊断。仓库策略输入复用相同检查，拒绝非有限数值和超过 64 层的嵌套。
- Updated dependencies [953effe]
  - @openge/forge-deterministic-json@0.3.0
  - @openge/forge-artifact-integrity@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [fff6df7]
- Updated dependencies [fff6df7]
  - @openge/forge-deterministic-json@0.2.0
  - @openge/forge-artifact-integrity@0.2.0
  - @openge/forge-path-safety@0.2.0

## 0.1.0

### Minor Changes

- 141ca27: 新增领域无关的仓库策略基础模块，提供 manifest 校验、三态条件求值、确定性选择和依赖冲突诊断。
  Node 入口和 CLI 支持有界来源读取、摘要校验、显式 prepared 会话及结构化输出，并验证快照隔离、路径边界和真实包消费。
  新包以 `0.1.0-rc.0` 完成首次 bootstrap 后，由正常 Changesets 发布流程推进稳定版本。
