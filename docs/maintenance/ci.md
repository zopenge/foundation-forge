# CI 验收与覆盖率

日常开发使用[本地验证](validation.md)。本页适用于人工验收候选提交、调整 CI 或定位覆盖率汇总失败。作业、版本和分片数以 [CI workflow](../../.github/workflows/ci.yml) 为准。

[验收候选提交](#手动-ci-验收) · [作业分工](#ci-公共门禁与覆盖率分片) · [调度与预算](#调度与预算) · [产物与重跑](#产物与重跑)

## 手动 CI 验收

`.github/workflows/ci.yml` 仅接受 `workflow_dispatch`。不添加 push、PR、schedule、`workflow_run`、`workflow_call`、`repository_dispatch` 等自动或间接入口，也不从其他自动化中代为 dispatch CI。

发布前由维护者执行一次完整手动验收：

1. 确认候选提交已推送，工作区干净，并记录 `git rev-parse HEAD` 与 `git ls-remote origin refs/heads/<branch>` 返回的精确 SHA，两者必须一致。
2. 在 GitHub Actions 的 CI 页面选择验收分支并执行 Run workflow，或显式运行 `gh workflow run ci.yml --ref <branch>`。默认分支必须已包含 `workflow_dispatch` 配置。不要自动重试或用占位成功状态替代验收。
3. 使用 `gh run list --workflow ci.yml --branch <branch> --event workflow_dispatch --json databaseId,headSha,event,status,conclusion` 找到本次运行，再用 `gh run view <run-id> --json headSha,event,status,conclusion,jobs` 核对事件、精确 SHA 和结果。必须是候选 SHA，所有矩阵任务均成功，不能接受旧运行、跳过任务或仅有部分平台通过。
4. 保留运行链接和候选 SHA 作为验收证据。Linux Ubuntu 24.04 与 Windows 2025 都只使用 Node.js 24，各自执行公共门禁、覆盖率分片和必需汇总，完整保留构建、lint、类型检查、循环依赖、覆盖率、浏览器边界和真实 tarball 消费验证。CI 矩阵收敛不修改公开包的 Node.js 兼容范围；矩阵外版本不再具有每轮完整 CI 的兼容性证据。
5. 候选提交发生任何变化后重新验收并核对新 SHA；合并或发布时再次确认实际交付 SHA 与验收证据一致。

验收前只读核实目标分支的 required status checks、规则集及合并队列。手动运行绑定候选提交；若保护要求其他提交或自动事件的检查，先明确满足方式和所需最小规则调整，再由维护者确认。不得自行降低保护、伪造状态或绕过权限错误；未解决的 required checks 应作为合并阻塞报告，避免永久 pending。

独立的 `.github/workflows/release.yml` 继续沿用 main push 与手动预发布入口，按[发布流程](releases.md)执行；它不会代为启动 CI。手动 CI 策略不取消发布流程自身的 `pnpm check:full`、构建、打包验证与发布门禁，main 更新仍保留原有自动发包契约。

## CI 公共门禁与覆盖率分片

Linux 公共门禁通过 `pnpm check:ci --gates` 执行完整构建、静态检查和真实 tarball 消费者验证。Windows 公共门禁通过 `pnpm check:ci --gates-from-linux <目录>` 恢复已核对的同次编译产物，并在 Windows 上实际打包、安装和验证消费者。覆盖率分片从干净 checkout 安装依赖，准备构建产物后调用 `pnpm check:ci --coverage-shard <index/count>`。Windows 覆盖率分为八片，每台最多四个 worker，Linux 分为三片，每台最多两个 worker。Windows 分片将包内声明的原生进程测试放到同一分片的串行项目，在普通测试排空后由一个 worker 执行。两个平台的公共门禁与覆盖率汇总各以一个 worker 执行。根上下文审计实际 worker 预算。公共门禁与覆盖率分片均不产生 full 收据。

GitHub 托管的 Linux 公共门禁在构建、打包和干净消费者安装完成后，并行执行消费者验收与静态检查。静态检查依次运行 lint、类型检查和循环依赖检查。只有托管的 `verify-gates` 作业显式设置 `FORGE_CI_DISTRIBUTED_LINUX_CHECKS=1` 时，Linux 脚本测试才交给独立作业。单独运行 `pnpm check:ci --gates` 仍会执行全套脚本测试。

Windows 公共门禁在恢复已验证的构建并完成干净消费者安装后，并行执行消费者验收和循环依赖检查。只有托管的 `verify-gates` 在执行 `--gates-from-linux` 时显式启用 `FORGE_CI_DISTRIBUTED_WINDOWS_LINT=1`，才由独立 Windows 作业恢复同次构建并运行 `pnpm lint`。其余消费者验证和完整类型检查分别在两台 Windows 运行器上并行执行。Windows 多 worker 分片将串行文件按其独占的容量折算权重，同组优先调度已知的长用例。更新 `coverageShardWeights` 时使用可比较的 CI 文件耗时，核对两个平台的最慢分片。覆盖率汇总独立核验全部覆盖率测试文件的完整并集。

Linux 和 Windows 各有一个独立的脚本作业，与公共门禁并行准备。两者都恢复同一次运行最新成功的 Linux 构建，再以一个 worker 执行 `pnpm test:scripts`，按自动发现的完整集合逐文件隔离执行。

包可用 `windowsCoverageShardWeights` 和 `linuxCiCoverageShardWeights` 分别覆盖个别文件的通用权重。后者仅在 Linux 分片检测到 CI 工作流定义的 `FORGE_CI_LINUX_SHARDS` 时生效，Release 分片与本地完整检查沿用通用权重。校准时用同平台、同预算的多轮文件耗时中位数，核对最慢分片和合并后的完整测试集合。当前 Linux CI 按每秒约 5 个权重单位估算，优先校准偏差至少 25 个单位的文件，最低权重为 1。

托管 Windows CI 的公共门禁验证全部公开入口及优先级 smoke。并行的 Windows 原生构建与消费者作业在编译产物比对通过后，实际打包、干净安装并使用单个 worker 运行其余 smoke。Windows 覆盖率汇总分片完成测试后上传自身收据，再等待其他分片完成并合并。下载列表缺少汇总分片当次产物时，合并使用该作业本地生成的收据和覆盖率数据，统一校验所有分片。

托管 Windows CI 优先验证真实 checkout、原生进程停止、制品封存和已安装 tarball 的发布后恢复。真实候选凭据发布核对完成命令的正常关闭，原生阶段用例核对原锁、受保护元数据和停止证明。重复的阶段场景保留在适用平台的完整验收中，包括分阶段晋升等待、跨候选别名续发、无远端副作用时重新封存、扩展状态矩阵、源码级完成重试和活动发布期间的并发观察。Windows 原生退役场景验证旧候选的精确续发，完整 Windows 验收同时叠加验收失败与部署应答丢失。Windows tarball 从公开 SDK 直接发布后验证失败与公开 CLI 重试。Linux 及完整验收执行带准备、状态和续发的 tarball 流程。覆盖率合并检查全部测试文件及实际通过和跳过的计数。

## 调度与预算

真实进程集成测试须分别设置操作期限、测试正文和收尾预算。Windows 身份命令保留七秒操作期限。原生身份比对先用独立的真实 PowerShell 进程加载进程 API 并确认关闭，准备限十秒，随后启动新的真实命令做比对，测试正文限二十五秒。CIM 终止用例的首次真实进程查询限二十五秒，后续身份复核、终止与再次读取共用十五秒，外层正文限四十五秒。其他 Windows 身份命令正文为十五秒。真实 Git 集成用例为十五秒，Windows owned scope 的启动和终止各保留十秒，正文为二十五秒，自有资源收尾为十五秒。外层余量覆盖冷启动、调度及实际关闭，不改变生产期限、断言或纯单测默认值。调整预算必须先保留失败阶段证据，再用真实进程回归验证，不能靠重复重跑掩盖问题。

所有生产分片、公共门禁和合并作业从 workflow 顶层 `FORGE_CI_NODE_VERSION` 取得同一精确 Node 24 补丁版本。不能只向 setup-node 传主版本或范围：不同 runner 的预装缓存可能选择不同补丁，从而被 blob 的严格运行时绑定拒绝。升级该值时重新验收整组作业；Linux 仍只有一个 Node 版本，合并校验继续拒绝补丁不同的输入，不通过忽略版本差异恢复。

Windows CI 从 npm 官方 registry 下载 `package.json` 固定版本的 pnpm 发行包，核对 SHA-512 摘要后解压到 runner 私有临时目录，检查实际版本后才加入作业路径。随后使用 `setup-node` 的 pnpm 依赖缓存与冻结锁文件安装。Windows 汇总沿用分片上已安装的环境。Linux 和发布流程继续使用各自原有的 pnpm 初始化。

包可在自己的 `package.verify.json` 声明 `coverageShardWeights`，将实际存在的相对测试文件路径映射到正的相对耗时权重；未声明的文件按 1 计。调度按权重从大到小，将下一文件放入当前累计权重最小的片，路径顺序用于稳定处理并列；提示仅由所属包维护，中央脚本不保存包名或测试清单。非法、缺失或未进入当前测试集合的提示会失败。权重不是超时、通过条件或缓存，原完整文件并集与覆盖率门禁独立核对。普通本地及发布 full 不启用此 CI 调度器。

## 产物与重跑

单片通过且原 context 最终审计成功后，才生成标为 `ci-coverage-shard` 的报告和官方 blob。报告只包含源码/构建指纹、运行时、workflow run/attempt、文件与计数、blob 摘要及 worker 审计，不保存完整环境或凭据，也不写出 full 发布收据。覆盖率 artifact 保留一天，包含该片的两个结果文件。整个 `tmp/` 和消费者工作目录均不上传。

Linux 脚本作业与覆盖率分片复用当前 workflow run 中由独立作业编译的构建。汇总由 Linux 第 2 分片在原工作区执行，复用已经安装的依赖和恢复的构建。Windows 公共门禁、lint、脚本作业和全部覆盖率分片复用同一次运行中 Linux 作业最新成功 attempt 的 TypeScript 编译产物。Windows 消费者作业和类型检查作业各自原生编译，分别与该次 Linux 构建比对摘要。比对通过后，各自使用本机编译产物进行 tarball 验证或完整类型检查。

两个平台通过分片收据重新核对源码、构建摘要、精确运行时、worker 审计及 blob 摘要。恢复构建前核对提交、源码和全部构建摘要，且拒绝覆盖已有的 `dist`。每份收据须对应 GitHub 报告的最新成功 attempt。兄弟分片失败时，负责汇总的分片也会失败，可一起重跑失败作业。单独重跑一个已成功的分片后，还需重跑同平台负责汇总的分片。重新编译 Linux 构建时，`Complete CI` 要求两个平台的脚本作业、Windows 公共门禁、Windows lint、全部覆盖率分片、Windows 原生消费者作业和类型检查作业均对照新构建。跨 run、未来 attempt、非法或损坏的旧覆盖率候选仍失败。显式本地运行使用独立的 null/null 绑定，不能与托管 run 混用。

人工只重跑一片时，其余片可复用本 run 中绑定完全相同的成功产物；选出的完整并集仍须恰好包含全部当前测试文件，缺片、重复、遗漏及原作业未收尾都失败。真实 Vitest 合并原始覆盖率，核对文件及计数，再沿原覆盖率报告事务发布；不重新执行测试，不把部分成功当完整成功。

最终 `Complete CI` 使用 `always()`，要求两个平台的公共门禁、全部覆盖率分片、两次完整汇总、Windows 原生消费者、类型检查和 lint 作业、两平台独立脚本作业都成功。除了两次原生构建比对、消费者检查和类型检查，还会逐一核实两个脚本作业实际下载了最新成功的 Linux 构建、恢复成功并通过全套脚本测试。验收记录检查全部必需作业的终态和整轮墙钟，包括队列等待。

异步写入、合并及收尾后仍检查晚到取消，CLI 在返回成功前同步读取取消门闩；这次末尾检查是成功提交点。其前取消会返回失败，已有局部报告可保留诊断，但该失败作业不会上传或满足汇总依赖。提交点后的取消不追改已完成的作业。原始合并错误与收尾错误同时发生时，两者及原始 cause 都保留。

普通开发与发布继续使用 [日常快速检查和完整验收](validation.md)。分片是独立 CI 的等待时间优化，不是发布门禁的缓存或替代。所需 fixture 和生成逻辑随仓库维护，干净 checkout 会现场生成输入及报告，实际收益须以候选 CI 的完整终态及墙钟为准。
