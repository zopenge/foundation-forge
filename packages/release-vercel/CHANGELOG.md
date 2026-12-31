# @openge/forge-release-vercel

## 0.16.5

### Patch Changes

- e4bcb9f: Retry transient proxy failures before receiving headers on metadata GETs within the original request deadline. Uploads, promotions and alias assignments still run once.

## 0.16.4

### Patch Changes

- 386866d: Use an explicitly selected loopback HTTP proxy for prebuilt CLI uploads. Support verifying the last completed production receipt from a separate checkout during recovery of an unpromoted create.

## 0.16.3

### Patch Changes

- b4e7e75: Verify the original Windows Job owner and root during explicit retirement of a prebuilt first check interrupted before the terminal write. Preserve the missing report and require a fresh check on the next publish.

## 0.16.2

### Patch Changes

- 45148a4: 在受管检出的 node_modules 中连续观察到普通文件或目录消失时，在原时限内退避并重新完整计量，避免包安装期间的临时目录重命名过早中断发布。保留原容量、取消、身份与链接检查。

## 0.16.1

### Patch Changes

- 7a07864: Verify Windows prebuilt preparation stopped by a disk budget limit during explicit retirement. Preserve the original failure and require matching process, host, and budget evidence before recovery.

## 0.16.0

### Minor Changes

- 741b5de: Report bounded prebuilt create diagnostics and bind a verified rate-limit refusal to the original managed publication. Allow external coordinators to reconcile a stopped, unpromoted creation against a verified and unchanged predecessor while preserving the original unknown outcome.
  
  Resolve the installed pnpm version selected by a native Windows launcher when its shim omits the JavaScript entry point. Managed installation still checks the exact package manager version.

## 0.15.9

### Patch Changes

- 838435b: 构建信息与显式路由的 API 响应使用有界字节流读取。超限后即使取消或关闭失败，也会保留原始超限诊断并报告清理状态。

## 0.15.8

### Patch Changes

- ab0f280: Reduce managed checkout journal overhead by sizing reads to the open file, checking sibling paths concurrently, and avoiding duplicate metadata probes. Keep file identity, content, and byte-limit checks on every observation.

## 0.15.7

### Patch Changes

- 178a3d1: Validate reserved metadata against the original file identity and bytes before and after rename. Reject changed terminal receipts before committing the next state and retain unverified evidence for inspection.

## 0.15.6

### Patch Changes

- 6efc1af: Use the final fresh disk observation for the successful checkout journal write on Linux and reduce the overhead of enumerating each directory.

## 0.15.5

### Patch Changes

- 7f4ed49: Reduce prebuilt artifact verification and staged cutover overhead while keeping fresh input, provider and process-closure checks at publication boundaries.

## 0.15.4

### Patch Changes

- ededd19: Let staged production promotion briefly wait for the observed previous artifact to leave the public edge while still requiring exact production verification before running completion jobs.

## 0.15.3

### Patch Changes

- b636d0b: Share one fresh Linux disk traversal between a durable command journal write and its adjacent budget admission, while preserving peak byte limits, periodic checks, and terminal recovery evidence.

## 0.15.2

### Patch Changes

- 5c1a06b: Accelerate Linux managed release disk observation with the existing traversal policy in a dedicated read-only process, keeping cancellation and deadlines on the publisher.

## 0.15.1

### Patch Changes

- da9c261: Share budget monitoring for bounded native Vercel verification, avoid rereading the same sealed artifact inventory within one check, and report managed release timings for stages, disk scans, artifacts, provider reads, and journal writes.

## 0.15.0

### Minor Changes

- 428e6b6: 支持在新建的受管 checkout 中校验已暂存候选的原始产物并继续发布。切流仍绑定同一提交、同一产物和同一个受保护的 Vercel deployment，并使用既有验收和发布收尾流程。

## 0.14.0

### Minor Changes

- 4e88c76: Prepare protected production candidates for later promotion using the same verified deployment, source and artifact. Retain exact journal and checkout bindings through the two phases.

### Patch Changes

- 1d8ba59: Run managed pnpm lifecycles in a hidden Windows console with bounded Job drain. Preserve exact completed acceptance when retrying completion, and retain recovery for an earlier Windows verification with a drained native scope.
- 8396930: Retry a transient Windows journal rename failure within a short budget, revalidating ownership and the exact temporary file before every retry.

## 0.13.8

### Patch Changes

- 106c29c: 减少冻结 checkout 核验中重复的磁盘预算扫描。固定的只读 Git 命令共享批次级预算监控，每条命令仍须分别核验授权、进程身份和关闭证明。
- 59933ba: 受管 Git 快进保留退出码和错误输出，关闭超长差异统计。Windows 文件观察使用有界并行读取，保留全量计数和路径校验。已确认消失的普通构建子目录走既有整扫重试，仍拒绝可见的命名空间和身份替换。
- Updated dependencies [a4dff49]
  - @openge/forge-process-control-node@0.7.2

## 0.13.7

### Patch Changes

- Updated dependencies [fff6df7]
- Updated dependencies [fff6df7]
  - @openge/forge-artifact-integrity@0.2.0

## 0.13.6

### Patch Changes

- 164414b: 明确候选凭据解析的取消和资源归属，并补充原运行续发所需的部署 ID 及旧版状态目录的切换条件。

## 0.13.5

### Patch Changes

- d0d07b6: 候选 marker 的 HTTP 请求在凭据解析后开始计时。两步共用部署绝对截止，HTTP 超时后等待 transport 清理再返回。
- Updated dependencies [d0d07b6]
  - @openge/forge-process-control-node@0.7.1

## 0.13.4

### Patch Changes

- 294c0b0: Windows 受管退役已核验原 Job 排空及同宿主绑定时，若原生进程句柄访问被拒绝，使用精确 PID 的 CIM 创建时间确认原实例已离开。身份缺失、歧义或无法确认复用时继续保留恢复阻断。

## 0.13.3

### Patch Changes

- 4a6c7f7: Windows 上的受管 prebuilt 验收失败后，可以凭原生 Job 排空及原候选的绑定证据释放本地锁。续发复用同一候选与制品，重新执行验收，并保留原失败收据。

## 0.13.2

### Patch Changes

- d50096b: 按 Vercel 推广接口接收 HTTP `201` 和 `202`，查询项目时显式请求推广任务状态。普通 prebuilt 推广已由同槽成功 `verify` 确认时，后续发布可消费原归档证明，保留原始回执，无需再访问旧候选。

## 0.13.1

### Patch Changes

- d14e2f5: 支持显式退役已确认原 Job 清空的 Windows 失败检查。随后普通恢复可在同槽返回原运行的本地停止凭证，保留原失败收据和状态，无需重启调用方。

## 0.13.0

### Minor Changes

- 795c33a: 为受管 prebuilt 发布增加显式 Vercel API 路由和已创建候选的同槽续发。续发重新核对原封存产物及停止证明，沿用同一部署执行后续验收、提升和完成任务。全部远端效果均未尝试的旧候选可以在同槽重新封存。

## 0.12.0

### Minor Changes

- 9b7412b: 受管 SDK 调用通过独立的原生租约管理生命周期，上层可在同一 Node 进程恢复。恢复和退役核验原运行的停止或未启动证据。预算观察截止时保留可核验的终态记录和原失败。新增带精确运行 ID 的 checkout 丢弃入口及独立的单次观察截止配置。

## 0.11.4

### Patch Changes

- bac6b8c: Pace bounded budget rescans after an observed checkout payload refresh while preserving the shared observation deadline and full-scan accounting.

## 0.11.3

### Patch Changes

- 78528b4: 公开 `acquireLocalDirectoryLease`，在 Windows x64 和 Linux/glibc x64 上按规范化目录身份持有本机互斥。`forge-release-vercel` 的恢复与退役共用该实现并保留原锁绑定，进程停止证据和远端写入所有权仍独立核验。
- Updated dependencies [78528b4]
  - @openge/forge-process-control-node@0.7.0

## 0.11.2

### Patch Changes

- 6269bd4: 为原生受管 prebuilt 候选 marker 增加可选的 `candidateMarkerAuth`。SDK 在 provider 核对候选身份和 READY 状态后惰性读取凭据，并在同一次调用内按精确 HTTPS origin 复用。凭据仅用于候选 marker GET，保留现有代理、无重定向、严格摘要校验及单次原生提升。

## 0.11.1

### Patch Changes

- bc74958: 受管 prebuilt status 在核对原绑定后报告候选的 BLOCKED 等失败状态，保留原收据、部署身份与云端效果，提供原发布阶段、观测时间和有限的权限阻止码。

## 0.11.0

### Minor Changes

- 3795850: 默认 prebuilt API GET 改为单次有界 native HTTPS，统一要求受保护的 VERCEL_TOKEN，不再使用 CLI 登录凭据。保留较小配置及原轮询剩余截止、30 秒与 64 KiB 上限、完整取消和真实 request/socket 关闭；宿主预算与门禁收束不再误占请求计时。Git 交付、自定义 transport 及单次云写入和未决效果协议保持独立；普通 publish 不新增无 ID 续发或检查缓存。

## 0.10.4

### Patch Changes

- d6be1a5: 为受管预算失败的逐轮摘要补充有界首错、独立重扫阻断和最终错误选择见证。操作与参数角色只使用有限类别，时间复用本轮单调起点并在原截止前冻结；保留原扫描、错误选择、配额、重扫和真实进程关闭语义。

## 0.10.3

### Patch Changes

- 750b205: 为受管预算的 BUDGET_UNKNOWN 观察失败补充至多三轮扫描的耗时、进度及有限原因摘要；在原截止前保存不可变快照，保留真实重试见证、首错和进程关闭语义，不改变扫描算法、采样、期限或预算。这是诊断增补，不保证消除现场观察超时。

## 0.10.2

### Patch Changes

- e80e760: 让受管预算的目录和文件遍历共享原有四分支额度，避免独立窄子树被目录提示强制串行化。可重试首错中断的在途目录仍补齐身份与规范路径复核，保留不可重试见证、原始字节与完整条目计数、两次重试、原期限和关闭门禁，不跨次缓存观察结果。

## 0.10.1

### Patch Changes

- 498337e: 为受管预算目录替换增加有界相对路径、变化类型、作用域及前后文件身份诊断。仅普通 checkout 子目录的纯身份变化可在原重试次数和同一期限内丢弃整扫后重新观察，持续变化仍保持 UNKNOWN；槽根、checkout 根、Git 元数据、链接及规范路径变化继续拒绝，保留原始字节、条目预算和关闭门禁。

## 0.10.0

### Minor Changes

- 2d5989c: 新增显式 Node HTTP(S) 传输、只读选路描述与脱敏错误分类，支持独立连接池、环境快照和 HTTP/HTTPS CONNECT 代理。生产 build-info 读取复用该传输，默认显式直连并在每次读取后回收连接；可通过运行选项传入代理配置。

### Patch Changes

- Updated dependencies [2d5989c]
  - @openge/forge-http-transport@0.1.0

## 0.9.1

### Patch Changes

- ccd1f46: 按职责拆分内容身份、读取索引及受管发布合同，消除运行时、类型与混合文件依赖环。历史来源校验归入源绑定层，保留原有收据、配置绑定与恢复语义。

## 0.9.0

### Minor Changes

- 7572183: 移除旧 schema 2 运行状态的读取与历史校验豁免，仅接受同时绑定原宿主和历史清单的 schema 3 运行状态。配置、报告、收据、锚点与独立停止证明仍沿用各自当前的 schema，不随运行状态版本变化。
  
  删除 `confirmOrigin` / `--confirm-origin` 及人工确认旧运行来源的退役路径，退役仅使用运行开始时记录的原宿主证据；不再接纳旧 command-gate/result 文件。当前 schema 3 的恢复、后续开机退役、未启动尝试的显式弃置、停止证明及幂等收尾保持。
- 329d6bb: 将发布恢复锚点、workspace 收据与需要保留的预构建输入移至持久目录 `state/forge-vercel-release/`，与 `tmp/` 临时过程材料分离。升级前须通过原工具版本在原宿主完成或退役活动运行；不自动查找、复制或降级复用旧目录中的恢复状态，移动路径和文件身份不能保持原恢复证明。
  
  仓库上下文发现默认忽略新的 `tmp/` 临时目录，避免将生成过程材料重新收集为源码。

### Patch Changes

- 67d7e9e: 部署 CLI 的私有配置和缓存使用执行 checkout 内的 `tmp/forge-vercel-release/`，不再随保留上传输入落入持久状态目录。临时根缺失时现场创建，并在创建与回收时核对路径链和目录身份；清理 scratch 不删除持久制品或发布恢复证据。

## 0.8.1

### Patch Changes

- 2c8db24: 修复受管命令在授权前超时后仍尝试迟到授权、导致原始超时被 JOURNAL_FAILED / INACTIVE 覆盖的问题。保留真实停止证明、所有守卫和原有命令期限，并提供有界启动阶段、预算排队及扫描计时，帮助区分目标脚本执行与授权前等待。

## 0.8.0

### Minor Changes

- 10c3226: 为受管发布增加显式 `retire --run-id UUID --abandon-unstarted` 及 SDK `abandonUnstarted` 选项。仅当原 Windows 宿主、首 Git 未绑定身份、持久化空作用域、匹配失败回执和无 SDK 写入副作用等证据全部成立时，才归档原始 UNKNOWN 并允许重新开始；默认恢复和后续开机门禁保持不变。归档后重试仍重新确认原协调者退出。
  
  保留受管进程的首个启动失败分类，并通过有界白名单诊断报告启动失败阶段，避免后续清理错误覆盖最初原因。

### Patch Changes

- Updated dependencies [10c3226]
  - @openge/forge-process-control-node@0.6.1

## 0.7.3

### Patch Changes

- a2d0464: 修复受管命令在启动取消时遗漏真实进程身份和作用域的竞态；取消后仍禁止授权目标命令。
  
  精确识别由当前历史绑定的已归档终止凭据，避免前一代凭据阻塞同槽后续运行；保留对陌生、被替换或绑定不一致凭据的拒绝，不改写未知状态。
  
  限制工作区用量扫描的并行元数据读取，并在失败或取消后排空已开始的读取，保留新鲜文件身份、链接边界与原预算限制。

## 0.7.2

### Patch Changes

- 32e1c6b: 预算扫描在读取子项前关闭有界目录枚举，避免 Windows 安装重命名被自身搜索句柄阻塞；Windows 受管 pnpm 安装使用 copy 导入，减少共享 store 硬链接与观察的 I/O 争用。保留既有依赖、生命周期、字节与空闲空间门槛、观察截止、重试及恢复证据要求。

## 0.7.1

### Patch Changes

- ff87170: 修复启动意图写入后、调用 runner 前取消被误记为未知进程关闭的问题：独立封印未启动证明，使正常恢复能够保留原取消结果；既有启动证据、历史 UNKNOWN 和缺失证明仍保持阻断，不补造 OS 关闭或发布成功。
  
  预算观察超时增加无路径、无内容的阶段、条目、尝试次数和时间信息，并保留已记录的命令终止及退出上下文。原观察期限、重试次数、字节与空闲预算、链接及根身份校验保持不变，不宣称修复所有 I/O 争用或提高预算。

## 0.7.0

### Minor Changes

- 82518b9: 增加显式的 prebuilt 发布后完成阶段：在同一受管锁与原生进程生命周期内验证生产目标并运行有界幂等任务。未完成时保护原始输入，只有明确 verify 重试才追加尝试；保留原失败、关闭证明和已发生的发布副作用，不自动重复创建、绑定或 promote。

## 0.6.0

### Minor Changes

- bb2177a: 预构建制品保留完整闭包内的相对符号链接，支持 pnpm 依赖布局和函数别名，并通过官方 CLI 的 tgz 归档上传。封存绑定链接文本、类型、目录和解析目标，拒绝外逃、断链、循环、大小写冲突及跨平台解析差异；文件和字节上限、恢复及未知云副作用门禁保持不变。
  
  归档子进程使用私有配置和缓存，并保留文件及链接归档头权限；无法由官方归档物化的空目录明确拒绝，目录权限仅用于本地封存一致性。取消和截止检查覆盖资源预留及最终元数据读取，防止晚返回成功。
  
  同时核对原生文件系统和 Node 默认 realpath 的目标，拒绝 Linux 上模块解析与原生路径解析产生歧义的链接。

## 0.5.0

### Minor Changes

- 98910f7: 增加显式 prebuilt SHA 版本主机名模板、构建前 URL 和无秘密候选上下文；通过独立 alias 意图及至多一次绑定，在版本入口验收后提升同一部署 ID。未知结果仅只读续验，历史观察证明绑定原始候选，全部写入方仍须共享外部串行协调。

### Patch Changes

- 3fc34ba: Windows Process Control 支持显式注入 Core 身份 reader，终止及升级前逐次复核，不回退到命令后端。Windows 发布执行显式共用原生启动与终止身份观测，预检计入原命令预算；能力缺失、身份变化、取消及关闭未知仍阻断发布。Windows workspace 执行要求 Windows x64 和已安装的原生预编译能力。
- Updated dependencies [3fc34ba]
- Updated dependencies [bc9e206]
  - @openge/forge-process-control-node@0.6.0

## 0.4.0

### Minor Changes

- 176b573: 增加显式预构建制品交付：复用受管来源、槽位与关闭协议，冻结自包含 Build Output，先暂存生产候选并核验真实部署身份及制品摘要，验收后提升同一部署并复核别名。保留消费者费用准入、独立云副作用记录和未知效果不重放的恢复边界，既有 Git 发布模式保持原契约。

## 0.3.2

### Patch Changes

- da5b896: 通过同一次受管 Git status 观察核对候选分支、HEAD 和脏状态，减少重复进程授权与日志持久化。元数据沿用有界 NUL 流协议，不占用应用输出捕获预算；缺失/重复元数据或进程关闭失败仍拒绝继续，诊断保留原脱敏规则。
- 9141224: 合并受管发布路径的 HEAD/索引跟踪检查，减少重复 Git 进程启动；保持逐次重新检查、祖先路径、暂存删除及 Windows 大小写保护。
- Updated dependencies [7949fbe]
  - @openge/forge-process-control-node@0.5.0

## 0.3.1

### Patch Changes

- e6aeabc: 统一受管发布与只读管理检查的身份观测预算，避免 Windows 身份读取超过两秒时提前终止正常 Git 检查。仍受原有总命令时限和最多十秒身份截止约束，保留取消、失败关闭及真实子进程清理，不自动重试发布。

## 0.3.0

### Minor Changes

- b361d9c: 将受管发布的执行结果、进程停止、本地资源收尾和远端副作用分开记录。新增独立有界终态回执及不可变历史，可靠停止后的失败、取消和超时可复用原槽；损坏的 payload 不再阻止保存停止事实。
  
  普通入口可续接具备完整证据的本地收尾，恢复事务崩溃后可在原生互斥锁内继续。dev 正常快进或 Vercel 登录不可用不再阻止本地封存；未知远端副作用仍保留，后续 push 必须重新核验，已确认接受的同一旧意图不重复推送。旧记录缺少停止证据时仍不能凭 PID 消失补造成功。

## 0.2.0

### Minor Changes

- d387554: 增加显式受管中断封存命令 retire：独立记录宿主来源确认与后续开机证明，在保留原始失败和 UNKNOWN 的前提下精确释放旧运行锁，支持封存中断后重入和同槽续用。新运行在执行前保存宿主来源；普通 recover 不再反复推荐无法补齐的历史关闭证明，并明确报告发布回执是否存在。

## 0.1.1

### Patch Changes

- 4019959: 内部普通与流式 Git 调用通过单次配置让自动维护、垃圾回收留在前台，避免它们脱离原命令的生命周期；保留已有维护策略、仓库配置、命令时限和未知关闭门禁。真实 Git 配置与 Trace2 回归覆盖新旧 Git 的调用方式。
- a2075de: 冻结源码复核和已提交配置读取保留 Git 执行失败、超时、取消和进程关闭未知的首错，避免误报为源码变化或配置未提交；仅在 Git 正常确认路径缺失时报告配置未提交，原有源码变化检查和发布阻断保持生效。
- 8329dfe: 受管 ignore 校验允许 CRLF/LF 行尾差异，继续拒绝未提交规则、clean filter 掩盖的改动及外部 ignore 来源。预算观察支持安装中暂时悬空的内部链接，按实际组件顺序验证既有祖先和根身份并拒绝外部或循环链接；已具备关闭证明的运行可以通过正式恢复入口复用槽位。生命周期失败保留脱敏底层首错，不被后续持久化错误覆盖，未知关闭状态仍不自动放行。
- Updated dependencies [24b09bf]
  - @openge/forge-process-control-node@0.4.0

## 0.1.0

### Minor Changes

- 5396af9: 新增显式 Git integration 发布工具，提供严格配置、固定候选 SHA、真实 Git 快进门禁、有界检查、生产部署与域名复核、并发锁及部分成功恢复报告。
- 47b1bd4: 使用 schema 2 显式区分工作区与受管提交输入，提供固定 Git checkout、冻结安装、全阶段锁、有界预算与真实进程关闭记录；新增精确收据选择、独立冻结验收和显式 recover，保留未知副作用及原始失败证据。

### Patch Changes

- 5495bc1: 完成首次注册与可信发布配置后，通过 next 流程发布带来源证明的 rc.1 候选，供消费方精确安装和验证。
- Updated dependencies [47b1bd4]
  - @openge/forge-process-control@0.3.0
  - @openge/forge-process-control-node@0.3.0
  - @openge/forge-command-runner@0.2.0
