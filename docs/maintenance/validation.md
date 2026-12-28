# 验证与快速反馈

从仓库根执行。Node 和 pnpm 版本以[根清单](../../package.json)为准。首次检出先安装冻结依赖。Windows 无控制台宿主先按 [Windows 验收](windows-checks.md)选择隐藏入口。

## 选择检查

| 任务 | 命令 | 结果边界 |
| --- | --- | --- |
| 日常交付 | `pnpm check` 或 `pnpm check:quick` | 单 worker，检查影响包和快速回归，列出未运行项，不生成 full 收据 |
| 候选提交完整验收（优先） | [手动 CI](ci.md#手动-ci-验收) | 指定已推送的提交，核实 Linux 与 Windows 的全部必需任务，保留运行链接和 SHA |
| 需要本地基线、完整收据或本地全量诊断 | `pnpm check:full` | 干净构建、真实打包与消费、lint、类型、包环、脚本、覆盖率和收尾审计 |
| 完整套件的串行诊断 | `pnpm check:serial` | 同一完整套件，测试预算为一，收据绑定该次环境 |
| 资源充足且明确选择高并发 | `pnpm check:full:fast` | 八槽完整验收，保留测试和消费者门禁，准入条件见下文 |
| 只验证出包与隔离消费 | `pnpm pack:check` | 可定位清单、文件、浏览器和真实安装问题，不签发完整收据 |
| 单独运行脚本或覆盖率 | 先 `pnpm build`，再 `pnpm test:scripts` 或 `pnpm test:coverage` | 检查指定阶段，使用标准监督和资源预算 |

修改行为时先用能复现失败的定向测试，再实施并复验。例子中的包名和测试路径换成目标包清单名及包内相对路径。

```sh
pnpm --filter "<package>..." run build
pnpm --filter "<package>" exec vitest run "<test-file>"
```

本地先跑定向回归，有基线时可运行 quick。遇到 `FULL_CHECK_REQUIRED` 时先核对输入和依赖。已获提交、推送和手动 CI 授权时，优先在候选提交上运行 CI，避免本地重复执行全量。尚未推送或无法运行 CI 时，记录已验证范围与待验收项。只有需要建立本地基线、生成完整收据或本地全量诊断时才执行 full，成功后再跑 quick。CI 不生成本地 full 收据，发布流程的门禁保持不变。

快速检查不会暗中启动完整验收。其他错误先定位首个失败，检查取消和资源收尾。不得将未运行项当作通过。

## 影响范围与收据

[选择器](../../scripts/check/check-mode.mjs)比较最近完整收据和当前输入。源码变化传递到工作区内依赖它的包。[quick](../../scripts/check/check-quick.mjs) 在受管上下文中执行零警告 lint、选中包的构建和类型检查、按 `quick-*.test.mjs` 发现的脚本回归及选中测试。包默认执行全部测试，可在包内 `package.verify.json` 显式声明 `quickTests`。

普通文档变更仍需执行脚本回归和文档检查。删除文件、修改工具链或未入选的集成测试、监督运行时变更、环境不匹配、依赖输出变化等会要求 full。判断依据是实际选择结果。quick 既不发布覆盖率，也不刷新完整验收收据。

[完整入口](../../scripts/check/check-runner.mjs)在所有阶段成功、输入未漂移后写入 `validation.kind=full`，绑定环境、输入、构建与真实 tarball 摘要。内部 `check:full:run` 无权独立签发收据。发布前及各发布阶段仍需核验匹配的完整收据。独立 [CI](ci.md) 不产生本地发布收据。发布流程见[发布手册](releases.md)。

## 验包与文档

- 工作区模型发现所有公开包、显式入口和命令。`package.verify.json` 必须声明 `browserExports`，即使集合为空。浏览器检查沿打包后的相对引用和工作区公开入口追踪依赖，实际浏览器行为仍需运行时测试。
- 真实消费者安装 tarball 并导入公开入口，按约定执行包内 `package-consumer/verify.mjs`。暴露 `bin` 时必须提供该脚本。测试专用 `consumerDependencies` 最多 32 个互异工作区包，registry 验证在网络访问前核对闭包，不扩大发布目标。类型 fixture 使用 `PACKAGE_CONSUMER_TYPESCRIPT` 从安装后的声明解析。
- [文档检查](../../scripts/validation/verify-documentation.mjs)覆盖 quick 和完整打包入口。仓库使用 Markdown 行内链接和井号标题，锚点可含中文。每个公开包在一个能力域拥有与包目录同名的中文页，须从[中文首页](../README.md)经该域 README 直达。技能目录须具备同名元数据和非空描述，技能正文及参考资料不得记录临时或个人路径。

## 调度与资源

[完整调度](../../scripts/check/check-full.mjs)按[共享预算](../../scripts/testing/test-worker-budget.mjs)安排阶段。`FORGE_CHECK_TEST_WORKERS` 可显式指定 1、2、4、6、8、10。在未显式指定预算和上级上限时，`pnpm check:full` 检查资源，满足快速模式条件选择八槽，若同时有至少 16 个可用逻辑 CPU 和 24 GiB 可用内存则选择十槽。未达八槽条件时使用两槽。自动选择仅传入本轮子进程，收据同时保留原始调用环境和实际选择。构建工具、夹具和原生监督进程有各自的生命周期。

- 一、二槽依次执行重阶段。四、六槽在构建结束后复用同一上下文。Windows 四、六槽先安装再运行脚本。单机 Linux 四槽给覆盖率三槽、消费者一槽。[Release 工作流](releases.md)独立分配两个只读作业给覆盖率。任何消费者正在读取产物时不得重建。
- 八槽快速完整验收要求至少 8 个可用逻辑 CPU、12 GiB 可用内存和工作卷 20 GiB 可用空间。显式选择快速模式时资源不足返回 `FAST_CHECK_RESOURCES`，与较低预算冲突返回 `FAST_CHECK_BUDGET_CONFLICT`。Windows 八槽和十槽脚本与打包并行，脚本结束后开始安装。六槽或八槽覆盖率与最多两个消费者共享同一预算，所有消费者关闭后即可回收私有安装树。
- 本地 Windows 八槽和十槽使用 [pnpm 虚拟存储](https://pnpm.io/10.x/settings#enableglobalvirtualstore)，限定在工作区临时目录。只保存第三方依赖组。每轮新建消费者、重新安装全部 tarball，并把工作区包与本次解包文件逐一比对。CI 和发布不使用此缓存。Windows 非分片覆盖率核对 Git 安装目录和构建标识，在专用测试进程使用同一安装中的可执行文件，保留宿主设置。
- `windowsFastSerialCoverageTests` 是原生独占清单的子集，仅用于本地八槽和十槽全量。未声明时保留整个独占组。托管 CI 继续使用原有平台分片和完整独占清单。
- 覆盖率、脚本与消费者共享预约。包内 `coverageWorkers`、`coverageShardWeights`、`windowsCoverageShardWeights`、`windowsSerialCoverageTests` 和 `consumerSmokePriority` 分别影响适用阶段的预算、顺序或分组。调整前检查实际运行配置与[CI 分片](ci.md#ci-公共门禁与覆盖率分片)，保留测试完整并集和门槛。
- 脚本测试位于 `scripts/tests/<类别>/`，按类别内的 `*.test.mjs` 发现，排除 `fixtures`。权重使用带类别的相对路径。脚本文件逐个由受管 Node 进程隔离。真实 fork 退出由父侧观察，不能提前释放槽位。首败停止新任务并等待活动任务排空，核对后代关闭、实际 worker 峰值、事件及租约。覆盖率汇总成功后才替换各包报告，回滚失败须保留恢复信息。

## 工作目录与清理

仓库忽略的 `tmp/` 仅用于可重建材料。完整缓存位于 `tmp/check-cache/`，运行日志、worker 事件和关闭证据位于 `tmp/check-runs/`。缺少缓存时用正式命令重建。持久发布报告位于 `state/release/`，不得随临时资源删除。文档遍历只在仓库根排除持久状态目录，源码中的同名目录仍要检查。

每个受管命令通过 `FORGE_CHECK_JOB_TEMP` 提供自有工作目录。测试负责释放自己创建的资源。父侧在未启动或确认 Job 已空且 dispose 完成后复核目录身份再清理。身份变化、关闭未确认或清理失败须保留原因。退出成功不证明所有诊断材料都已回收。不得改变宿主或用户环境、注册表和全局工具设置。
