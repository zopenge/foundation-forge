# Foundation Forge 工程约定

## 能力准入

**只接纳高价值、值得长期统一维护的公共能力。** 新建包、扩展现有包和回收代码都须满足[能力准入规则](docs/architecture/boundaries.md#能力准入规则)。统一维护的收益必须明显高于新增的依赖、接入、兼容、测试和发版成本。

- 核对至少两个独立消费者的真实调用，确认它们能直接共用同一份稳定契约，且核心规则的变化原因一致。能力须保持领域中立，可独立安装、测试和版本化。
- 根据实际调用、测试或修复历史，判断统一维护能否显著降低共同的出错风险、减少重复修复或简化复杂的边界处理。具体证据留在库外。
- 代码重复、行为一致或未来可能复用都不足以单独证明价值。简单、稳定、易于独立维护的实现默认留在消费仓。收益不明确时暂不回收。
- 回收时只提取能保持各方现有行为的部分。存在差异的路径留在消费仓，不为合并实现引入针对特定调用方的分支或兼容开关。

## 能力边界

- 公共契约和实现只表达通用机制。调用方负责选择策略、编排流程和管理专属状态。基础层不得感知或识别具体调用方。
- 包依赖必须符合[架构边界](docs/architecture/boundaries.md)并构成有向无环图，禁止直接或传递反向依赖。Core 不依赖 Provider，Provider 可依赖 Core，Provider 之间不得相互依赖。显式选择实现，禁止自动探测、隐式回退和公开第三方实现类型。
- 从构建、测试、CI 到运行时，仓库、发行包及其工具、配置、fixture、文档和示例均不得直接或间接依赖上层调用方，或记录其名称、内部类型、仓库坐标和路径、专属规则、接入迁移或发布历史、部署拓扑。允许引用通用标准、中立第三方库和基础设施，保留所需许可证、版权与归属。

## 按任务查找

先在[能力目录](docs/README.md)定位目标包。只读本次决策需要的资料。没有技能加载器时可直接打开下列文件。

| 任务 | 入口 |
| --- | --- |
| 新增能力、选择 Core、Provider 或组合层 | [设计决策](docs/architecture/boundaries.md#选择实现位置)与[开发技能](.agents/skills/developing-forge-packages/SKILL.md) |
| 修改现有包、修复缺陷 | [开发技能](.agents/skills/developing-forge-packages/SKILL.md)及目标包的公开入口与回归 |
| 调整 API、exports、CLI 或消费验证 | [验包技能](.agents/skills/verifying-forge-packages/SKILL.md) |
| 日常检查、完整验收、CI | [验证手册](docs/maintenance/validation.md) |
| 检查过慢、夹具成本或调度 | [性能技能](.agents/skills/optimizing-test-performance/SKILL.md) |
| Changesets、首发、发布与续验 | [维护者发布手册](docs/maintenance/releases.md) |

## 编码与依赖

- TypeScript 使用 NodeNext / ESM，相对导入和重导出带 `.js` 后缀。`index.ts` 和公开入口只汇总导出或极薄装配。解析、I/O 和状态机进入职责明确的模块。禁止 `as unknown as` 和诊断抑制注释。
- 运行时只产生结构化错误、结果和诊断。面向用户的文案由调用方负责。明确资源所有者、限制、取消与释放时点，保留失败后的真实状态。
- 依赖锁定精确版本，公开包只声明直接需要的运行时依赖。使用正式发行版和受支持接口，禁止直接修改、安装或构建时改写、再分发修改过的第三方源码或随包文件。
- 自动化从清单、工作区配置、Git 和 workflow 推导包名、入口、依赖、发布顺序、版本与仓库坐标。中央脚本不得复制这些事实。包特有验证由包维护，按约定发现。
- 新增或修改的注释、架构文档、交付说明默认用简体中文和 UTF-8。仓库与公开包 README 用英文。每个公开包在所属能力域有独立中文页。技能只保存可复用的方法，不写机器路径、临时位置、会话记录或历史审批。

## 验证与交付

- 功能和缺陷先观察针对性测试失败，再做最小实现并复验。本地优先做定向回归。完整验收优先使用已获授权的[手动 CI](docs/maintenance/ci.md#手动-ci-验收)，核对候选 SHA 和两平台全部必需任务。遇 `FULL_CHECK_REQUIRED` 时按[验证手册](docs/maintenance/validation.md)选择验收方式，避免本地重复跑全量。lint 零错误零警告，测试不得有未处理错误或异步泄漏。
- 浏览器入口及传递依赖禁止引用 `node:*`、`ws` 服务端或 Node 专用 transport。验包必须使用真实 tarball。按实际运行范围说明覆盖率、消费者与未测平台。
- 测试须能从干净 checkout 按标准步骤复现。固定 fixture、helper 与生成逻辑随仓维护。测试在自有目录创建并回收动态文件、仓库与进程。构建、打包和缓存可现场重建，不依赖忽略的诊断脚本、手工预置或历史产物。
- 临时文件和工作计划仅放仓库忽略的 `tmp/`，不得强制提交 `docs/superpowers/` 等工具计划。发布恢复证据放 `state/`，不得随临时资源回收。
- 中文改动检查 U+FFFD、连续半角问号和常见乱码，再回读确认。不得提交令牌、含认证的 `.npmrc`、其他包管理器的锁文件或本地打包产物。

## Git 与发布

默认使用当前分支和工作目录。只有明确要求才创建或切换分支、创建 worktree。未经维护者明确授权，不提交、推送、打 tag 或发布 npm 包。

发版源码及 Changeset 先在 `dev` 验证与提交，经 PR 合入 `main`。合并前核对全部差异、Changesets 预演和受影响包的授权范围。`main` 源码及版本变化均经 PR。每次版本变化须有 Changeset，候选版使用 `next`，稳定版使用 `latest`。

- A push to `main` automatically triggers `.github/workflows/release.yml`. 常规稳定版由 Changesets 创建或更新 `Version Packages`，合并后的推送自动发布。禁止用本地 `release`、`npm publish` 或 `release:request-next` 代替。
- `release:bootstrap` is only for brand-new npm packages confirmed absent from the canonical registry. 首次创建并配置 Trusted Publishing 后回归自动流程。
- 主分支只读探测缺包报告 `FIRST_PUBLISH_REQUIRED`，无法确定时报告 `FIRST_PUBLISH_UNKNOWN` 并继续 workflow，不引入长期 npm token。每条非 bootstrap 发布路径在打包或发布前独立复查，缺包或无法确认时阻止发布。
