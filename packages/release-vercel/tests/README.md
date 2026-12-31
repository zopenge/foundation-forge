# 验证分层与安全边界

[受管元数据](managed-metadata.test.ts) 使用真实文件检验小记录的读取分配，覆盖打开后文件增长、恰好达到上限、超限拒绝、同内容换文件和后续路径出现链接。四条同级路径并发检查时仍须等待所有观察结束，按既定顺序返回错误。

真实关闭协调器的恢复用例通过共享 `createTestTaskScope` 跟踪整个异步主体；测试超时或同池 bail 后，先排空后续操作和断言，再删除其仍可能作为子进程 cwd 的夹具。晚到错误继续报告，不把提前停止等待视为任务已终止。分页的三个只读协议用例共享一次真实构建的40来源输入；会修改源码或切换 generation 的用例仍独立创建，查询本身保留原5秒期限，准备沿用原hook期限。完整墙钟包含全部准备与清理，不能将阶段移动算成净提速。

测试按要捕获的失败机制划分。组件测试减少无关流程的重复执行，不把合成状态或边界错误当作完整发布成功；测试数量、覆盖率数字本身不能证明语义等价。

常规 Windows CI 由受管发布用例验证实际双 ref 推送、拒绝及冻结 SHA 续验，工作区模式的对应分支场景仍在 Linux CI 和完整验收执行。工作区锁、取消和有界命令输出在 Windows 保留实际执行。

`managed-checkout-observation` 用真实 Git 配置写入和 Node 命令验证非批次日记、执行前身份及最终闭合。包管理器接线合并到 alpha 真实 tarball 消费者原有的 Native pnpm install：postinstall 读取本次 checkout 的日记，确认身份已持久化后才输出独立整行 marker；首个 check 后验证唯一 install、非批次、exit 0、normal/empty、scope 身份及终止凭证摘要。该验证不额外执行 `pnpm store path`，不增加安装次数，也不修改原 fixture、消费者或生产命令预算。

`managed-directory-observation` 在真实目录枚举和子文件元数据暂停之间执行祖先目录重命名，覆盖 Windows 搜索句柄阻塞安装器的反例，并核对旧扫描被丢弃、在原预算内完整重启。仅当每轮都确认检出根下 node_modules 中的普通文件或目录消失时，才在同一截止时间内退避，最多整扫十次。连续目录身份替换仍以三次为限，外部 junction 则立即拒绝。容量、取消和祖先待处理名称上限继续核对句柄关闭和原 500000 条目门槛。`managed-install-policy` 经真实 Git clone 和真实 pnpm 验证 Windows copy 参数、冻结锁字节、同槽依赖标记、旧硬链接身份及源码不变。POSIX 保留原安装参数。这些回归不代替消费者生产发布验收，恢复证据要求保持不变。

`managed-prebuilt-publication` 用真实独立 checkout 恢复制品，并且只晋升原部署。常规 Windows CI 还用同一 checkout 验证晋升响应丢失后的绑定续发、只读状态及原收据字节，独立的无绑定重试由 Linux 和完整验收保留。`prebuilt-phase-input` 从真实锁和持久状态直接核对篡改后的制品被拒绝，省去为该反例重新 clone 和安装。别名、丢失响应和只读状态用例仍执行真实 Git 查询，重复的只读查询无需创建受管命令日记。写入、应用命令、锁和停止凭证继续使用实际执行路径。真实 tarball 的 alpha check 验证完整的原生受管查询和关闭。后续 prepare、publish 和 CLI 重试使用受限的只读 checkout 查询组件。实际变更和进程停止仍由受管执行器完成。

| 原故障场景 | 重组后的验证 | 保留的关键断言 |
|---|---|---|
| create 响应丢失后来源快进 | `prebuilt-recovery-phase` 的 unknown create | 未知创建仍拒绝新创建，create 一次、promotion 零次 |
| 历史 promotion 丢响应或明确失败，后续候选改变 production alias | 同文件的 lost-response / failed-job 两项 | 生产 guard 回读原目标并持久化绑定 proof；后续归档继续使用 proof，旧 archive 字节不改写、不重新查询失效的旧 alias |
| unknown / accepted 的同候选 alias 恢复 | 同文件的两项 alias 矩阵 | 只读验证形成真实归档 proof，原失败 receipt 与 archive 不改写，create/assign/promote 各至多一次 |
| completion 失败后的新 SHA、无旗标拒绝、完成后不重放 | `completion-phase` 与完整 `managed-completion` 失败后公开 retry | 原封存输入和 SHA 保持、失败 attempt 不改写、明确 retry 后真实 Native 成功才解除 pin，原 publish receipt 不变 |
| completion 超时、取消和身份未知 | `managed-completion-native` | 生产 completion 阶段执行真实 Native runner，原期限、身份、终止证明与 UNKNOWN 判定保持 |

阶段夹具的 SHA 与发布结果明确是组件输入，不声称来自真实 Git 提交或云端发布。普通阶段的命令集合为空；completion 阶段的 admission 与任务命令使用原生产 `ManagedSession`，关闭、身份与 terminal hash 必须来自实际执行。未知 Git、Git stream 和应用命令不能穿透受控发布边界。`prebuilt-phase-input/storage` 核对调用方输入、目录归属、实际持久化、锁及输入封存；组件记录不能充当 OS 停止证明。

managed-not-started 验证启动意图已写入、runner 尚未调用时的真实取消，封印绑定运行与命令的独立未启动证明；保留普通 state 提交中断后的只读归并，拒绝旧 UNKNOWN、已有 PID/identity/scope/closure、错运行或未封印输入。managed-checkout-observation 另保留前两个真实 Git scope 已关闭、第三个查询尚未启动的批次取消。停止不会成为正常关闭或发布成功。managed-budget-diagnostics 用测试私有时钟验证原观察期限及无内容进度，以真实非零退出和真实十秒 timeout 验证后续预算异常仍保留命令上下文；所有真实目标都必须观察关闭并回收，时间戳不当作因果证明。

真实 tarball 的未启动消费者只经过公开 SDK 与实装 CLI。测试专用 Node 模块注入仅包装 node:fs/promises.rename：先完成原 state rename，再触发原 AbortController；Git、锁、文件身份、原生进程与关闭保持真实，实验警告继续输出。公开 recover 必须成功，且不执行安装或检查、不改写原 CANCELLED 收据和 state 字节。helper 与 worker 随 package-consumer 维护，普通开发和发布不加载该注入，不依赖历史临时目录或 Codex。

`completion-config`、`completion-state`、`completion-history` 和 `completion-input` 分别验证显式旗标与配置、格式与绑定、追加历史与关闭门禁、真实目录与封存 manifest 的身份。`managed-completion` 从零依赖 Git 夹具准备独立 checkout，验证受管发布成功、生产目标、受保护元数据和并发拒绝。`managed-completion-retry` 验证真实任务失败后通过公开入口追加重试，并核对原发布收据。`completion-phase` 直接使用真实锁、归档与封存输入验证阶段决策。`managed-completion-crash` 在独立协调器写入发布收据前触发真实进程退出，随后核对安装和完成命令的停止证明、原发布意图、无成功收据续验及原归档字节。

managed-completion的运行中超时用测试私有注入时钟推进原1000ms命令期限，先确认payload已记录真实生产证明，再触发原runner的timeout回调；启动、身份、观察与原生关闭仍用真实期限，停止证明仍来自真实Job。另一个用例保留真实1000ms到期，延迟completion宿主身份交付，核对零payload、原发布副作用和UNKNOWN，不能把清空的Job补造为已验证身份或成功。completion-deadline验证时钟推进、普通定时器透传及清理；不修改宿主时钟或产品计时语义。

完整 completion 的准备观察同时等待真实任务标记与发布终态：提前结束会报告原阶段、结构化错误及失败步骤，不以标记超时掩盖首错。`managed-readiness` 的 120 秒标记期限从 completion 命令启动请求开始计时，完整来源/发布准备仍受原 180 秒用例总时限约束；请求通知不是 OS 身份或启动成功证明。读取跨过截止或取消后返回的标记仍被拒绝；finally 排空已开始的观察并清除私有计时器。排空可能额外等待在途 I/O，实际命令继续受原身份、命令、停止与 Job 预算约束；这次同步修复不等于 Windows SDK 根因已修复。

completion 阶段的云响应在生产发布阶段验证同一候选后，作为每个夹具自己的固定输入准备。模拟请求回调不再读写本地文件，避免把夹具 I/O 争用误报成原 1000ms 云请求超时；origin、路径与 artifact/revision query 必须精确匹配，响应逐次克隆且不共享缓存。`completion-phase-transport` 用受控文件阻塞复现旧 REQUEST_TIMEOUT，并核对错 query 拒绝、返回值隔离及真实制品被改后仍在 Native 启动前拒绝；生产 artifact/input guard、真实 tarball 云边界和完整 Native 发布代表均保留。

`managed-terminal` 的运行中超时用真实 payload stdout 证明任务已获准执行，再推进原 5000ms 命令期限，继续要求超时失败、准确终止凭证及错误 scope/owner/provider 拒绝复用。私有时钟只截获该 runner 的第一条匹配期限，后续同为 5000ms 的关闭期限透传普通时钟；不能暂停关闭预算来换取成功。原用例总时限、真实身份及关闭预算保持；真实墙钟的启动身份超时和预算诊断十秒命令超时仍保留。该场景验证实际 Native 超时及停止事实，不把命令启动前 UNKNOWN 视为运行中超时，也不声称测试暂停了真实宿主时钟。

真实tarball的alpha额外通过公开SDK完成受控云发布后的任务失败，再由实装公开CLI明确重试；核对精确context、追加attempt、旧收据字节、create/promote各一次。云API及部署CLI的I/O叶边界只连接自有loopback替身，应用命令、进程、Git、原锁与持久化保持原实现；不操作真实云，不将其声明为线上生产验收。共享helper随package-consumer维护，所有输入在本次私有fixture中现场生成，不依赖ignored诊断脚本或旧.tmp内容。

Windows崩溃夹具通过[windows-fixture-ancestry.ts](helpers/windows-fixture-ancestry.ts)在单个PowerShell命令内发现自有父链并复核同一PID集合，每次CIM查询都带明确过滤，保留原10秒期限。返回前逐项核对协调器身份、父边、实例身份和完整集合；额外进程、替换、缺失或环均拒绝。[windows-fixture-ancestry.test.ts](windows-fixture-ancestry.test.ts)同时验证协议反例和真实父子进程，不以全机枚举或合成身份代替清理归属证明。

| 不变量 | 保留的真实验证 | 组件验证的边界 |
|---|---|---|
| 完整受管调用链、冻结 SHA/配置、应用环境及成功发布 | 真实 tarball 的 alpha 消费者通过公开 Node 入口执行完整 managed check，随后由实装 CLI 执行 recover；独立 beta 仓库验证 CLI workspace 成功与 managed 外来 slot 拒绝。[managed-release-publication.test.ts](managed-release-publication.test.ts) 保留真实 clone、fetch、两个本地 refs 的成功 push、验收及冻结配置 verify | 发布组件在 Git 状态守卫下复用来源身份、管理路径和已提交 blob 的只读查询；真实变更、应用命令和未知指令保留受管日志。`protocolComponentSlot` 保留真实目录身份、原始锁与状态存储，不重复来源跟踪准入；首次 slot 准入、最终释放及专项来源测试仍执行原实现。复用、快进、缓存和锁文件字节由 [managed-checkout-reuse.test.ts](managed-checkout-reuse.test.ts) 单独验证 |
| 发布决策、平台验证与协调器报告 | [release.test.ts](release.test.ts) 保留真实 Git 发布、幂等、服务器竞态、锁替换/取消、回执选择，以及入场失败锁释放和推送后失败的恢复建议 | [publication.test.ts](publication.test.ts) 以完整 argv/次序的严格脚本覆盖失败矩阵、UNKNOWN checkpoint、effects、冻结守卫与平台请求；未知调用直接失败。[managed-publication-report.test.ts](managed-publication-report.test.ts) 通过生产协调器验证失败 effects、耐久 receipt、归档、恢复建议及真实锁释放；来源、checkout 和发布引擎仅作为组件输入，没有启动命令，也不生成合成 OS 关闭证明。假时钟只验证轮询和请求协议，不作为真实 OS 时限或关闭证据 |
| checkout 脏树/分叉、默认分支和 Windows 长路径 | [managed-install.test.ts](managed-install.test.ts) 仍创建真实仓库、执行 Git、核对原 HEAD/用户字节/锁文件及长路径；manifest 关闭失败回归保留原受管 session | `commandComponentSession` 只在 checkout/安装组件准备中使用普通真实命令，避免每个只读查询重复整个受管日志链路 |
| 推送接受但丢响应时保持 unknown 且不重放 | [managed-push-resume.test.ts](managed-push-resume.test.ts) 仍执行真实 bare Git push、注入已接受后的响应丢失、观察 refs、验证只推一次、归档 pendingPush 和真实终止凭证 | 协调进程在身份绑定后用原生容器启动，独立断言容器关闭且为空。夹具源仓的只读查询按 HEAD、引用、配置及索引状态复用，checkout 和远端引用仍由真实 Git 查询。常规 Windows CI 复核 checkout 并运行真实检查和推送，完整验收也执行安装 |
| 协调器崩溃后的远端观察与资源收尾 | [managed-recovery-worker.test.ts](managed-recovery-worker.test.ts) 保留真实子进程、pre/post-receive hook、远端拒绝/接受、协调器退出/强制终止、进程身份和后代清理；公开recover期间明确断言零push，未知场景保留原state/lock字节 | [managed-push-phase-worker.mjs](helpers/managed-push-phase-worker.mjs) 只准备真实推送阶段：首次来源准入与独立checkout仍真实执行，随后使用真实路径、原始锁和原子存储的协议守卫。只有push声明完整受管日志/关闭边界，不重复安装、检查和部署成功链，也不声明完整发布成功 |
| 固定五查询批次的安全门禁、停止证明与崩溃恢复 | [managed-checkout-observation.test.ts](managed-checkout-observation.test.ts) 保留每条真实 Git、独立 scope、身份、准入、预算、取消与关闭；[managed-checkout-observation-crash.test.ts](managed-checkout-observation-crash.test.ts) 通过正式 worker 的真实退出覆盖首查询后、停止证明写入前、state rename 前三个窗口，检查 UNKNOWN、停止事实、原 state/lock、无成功回执及远端 refs | 仅 `assertCheckoutFrozen` 的固定完整计划采用批次恢复粒度；停止证明耐久前整批保持 UNKNOWN。子 scope 关闭不替代批次证明，证明后的资源恢复不声明原操作成功；组件查询适配器显式不创建生产批次 |
| 已停止 run 可被正常入口归档，失败安装可恢复 | [managed-resume.test.ts](managed-resume.test.ts) 的停止凭证由真实 worker 生成。取消用例收到完整就绪行后触发取消，并核对收据记录的终止原因为 abort | 两种停止状态均核对公开入口在新 checkout 前归档旧 run。安装用例实际运行失败及成功两次 pnpm 安装，核对原失败回执、同一 slot 和 node_modules 标记 |
| OS 归属、PID/后代、权限/链接、持久化与关闭不能被伪造 | managed-process、managed-terminal、managed-state-transaction 与 process-control-node 的平台测试保留真实受管进程及文件故障；三个批次崩溃窗口验证真实停止事实 | [managed-session-fixture.ts](helpers/managed-session-fixture.ts) 直接准备当前协议组件输入，保留真实目录、锁、身份和原子存储，输入 SHA 明确为合成值；不以此代替 Git 来源验证或生成成功回执 |
| Windows 首次检查的协调者退出与收据缺失 | [managed-job-exit.test.ts](managed-job-exit.test.ts) 在独立进程运行构建后的 SDK 和真实 Windows Job，检查启动后终止协调者 | 限定本地项目，只提供项目查询响应。核对原进程、系统清单、文件与归档，拒绝 PID 复用、查询异常和错误绑定。保留原状态，禁止生成成功回执 |
| 独立检出与上传网络 | [managed-unpromoted-create.test.ts](managed-unpromoted-create.test.ts) 与 [prebuilt-publication.test.ts](prebuilt-publication.test.ts) | 仅接受已完成且与线上一致的前次回执，检查上传子进程的本机回环代理范围，拒绝不安全参数 |
| 退役的停止见证、宿主、锁、预算、取消和中断恢复 | [managed-retirement.test.ts](managed-retirement.test.ts) 操作真实文件、锁、状态、原生 lease/PID reader，并保留一个真实 claim 协调器强制终止 | 受控组件分别提供无已启动进程、原生空 scope 和未决 intent 的记录。精确 Git 脚本只提供组件输入，未知命令拒绝。历史原文和未决结果均保留 |
| 文件预算、链接解析、超限取消及元数据写入峰值 | [managed-budget.test.ts](managed-budget.test.ts) 保留全部真实文件计量、硬链接/junction、增长子进程及关闭断言；完整受管发布继续执行 Git 准入与同一预算监控 | [managed-budget-fixture.ts](helpers/managed-budget-fixture.ts) 直接准备测试自有目录、真实文件身份与互斥锁；锚点写入调用生产 `atomicJson`，保留元数据预留及可用空间检查。此夹具只准备预算组件输入，不生成发布成功回执或替代来源冻结验证 |

[component-session.test.ts](component-session.test.ts) 单独验证 session 与 worker 适配器：只读查询走真实查询，push、fetch、写 config、未知 Git/stream 指令及应用命令仍交给原受管边界。只读指令白名单位于 [component-command-runtime.mjs](helpers/component-command-runtime.mjs)，未知指令默认保留原执行，不按名称假定新指令安全。

worker 组件适配器只替换部分查询，因此同时替换并恢复测试范围内的 `observeCheckout`，避免把部分受管的组件操作误记为完整批次；`status` 仍通过原受管执行器。组件反例也在观察回调内执行原变更、未知指令和应用命令断言。

Windows 原生退役恢复用例显式启用只读工作区状态查询。它按原参数执行真实的 `git status`，通过 `--no-optional-locks` 禁止可选索引刷新，保留工作区、分支、HEAD 的观察和解析。出现后代的命令、候选验收、恢复及任务关闭仍由生产协调器执行，其他组件默认保留受管 `status`。

同一夹具的管理路径查询每次重读源码仓库的 HEAD、分支引用、索引和配置。只有这些测试输入与上次逐字节相同，才复用该只读查询的输出。索引变更立即刷新真实 Git 查询，仍拒绝已跟踪的管理路径。此优化只在上述测试的独立源码夹具中启用。

指定的 Linux 和 Windows 发布与完成用例也复用夹具内重复的源码身份查询。每次查询前重新读取 HEAD、分支引用、Git 配置和索引。创建真实提交、修改 origin 或暂存文件后重新执行 Git。工作区脏树检查、真实 checkout、变更命令、锁和进程关闭继续走原边界。独立的发布、状态核验、响应丢失恢复及完成重试场景按测试文件调度，各自创建和回收原有夹具。

固定批次矩阵中，真实查询scope关闭、查询间来源索引变化、批次外写config/应用命令仍由 managed-checkout-observation 的3个集成场景承担，崩溃测试分别观察 after-query、proof-before 和 state-before。取消、证明提交失败、state rename失败、旧证明拒绝、完整argv拒绝、首错和跨await迟到查询迁入 [managed-observation-protocol.test.ts](managed-observation-protocol.test.ts)：真实文件、目录身份、锁、状态与原子重命名不替换；命令边界只接收严格脚本的合成身份和关闭输入，不能当作真实OS停止证据。[scripted-command-runner.test.ts](scripted-command-runner.test.ts) 验证未知/乱序/非manual调用拒绝、授权前无输出或结果、取消和显式timeout模拟。真实进程取消及停止由 managed-process、managed-terminal 和真实崩溃测试继续验证。

managed-process、managed-terminal 使用直接准备的 session 协议夹具，来源准入由专门集成测试与 tarball 承担。managed-recovery 的集成测试仍通过 [committed-fixture-source.ts](helpers/committed-fixture-source.ts) 每次读取真实提交、配置 blob 与 remote；首次执行原 `openManagedSlot` 后，纯回执/状态准备使用协议 slot，并由正式 session 生成带宿主和历史绑定的 schema3。来源、remote、anchor、配置切换、真实 ancestry、worker退出/停止凭证和真实远端后果保留完整准入；公开恢复入口不替换。另11项回执选择、身份判定、缺失checkout、已停止归档与陈旧观察决策迁入 [managed-recovery-protocol.test.ts](managed-recovery-protocol.test.ts)：直接准备独立真实目录与锁，通过生产session生成当前schema3，保留真实状态/回执/归档和PID查询；Git来源及远端是严格组件输入，未知命令拒绝，不把空命令集合当作真实子进程停止证明。[committed-fixture-source.test.ts](committed-fixture-source.test.ts) 对照原冻结结果并检查新提交不会复用旧配置。

managed-state 的7项集成保留首次固定slot/独占锁、foreign/unignored/junction/corrupt准入、来源新跟踪管理文件和slot重绑定；文件身份精度、锁替换、回执分离/UTF-8及大小限制、外部Git元数据/坏JSON、anchor绑定/大小5项迁入 [managed-state-storage.test.ts](managed-state-storage.test.ts)，直接准备独立真实目录/身份/锁/store，合成receipt只作为存储输入且明确失败，不证明真实发布或OS停止。

[managed-recovery-lock.test.ts](managed-recovery-lock.test.ts) 的3项锁协议直接准备独立真实目录、原始锁和当前schema3，并建立自有最小Git仓库/空HEAD；父侧与真实child的索引守卫继续实际查询，仓库根断言防止向上发现外层工作树。仅省去与锁协议无关的完整来源冻结/首次slot准备，state来源SHA仍明确是组件输入。独立claim互斥、替换锁不删除、真实恢复协调器被杀后的claim恢复与state原字节断言全部保留；没有合成OS关闭证明。

worker 运行已构建的 `dist`，遵循仓库先 build、再测试/打包的标准顺序。所有 helper 随仓库维护，动态仓库、文件和进程在测试自有的 `tmp/` 目录生成并清理；不能依赖历史缓存、手工输入或忽略目录中的诊断脚本。调试 hook 仅用于采样，不能成为测试通过的前提。

`managedFixture` 在监督入口提供 `FORGE_CHECK_JOB_TEMP` 时，把动态仓库放入本次 Job 的短路径目录；没有该变量时仍从仓库 `tmp/managed-release-tests` 新建独立夹具。正常用例继续自行 dispose；父侧仅在确认 Job 空且目录身份未改变后清理该 Job 根，防止 worker 取消时绕过 afterEach 留下仓库。身份改变、关闭未确认或清理失败必须报告并保留本次定位信息，不能扫描并删除历史同名目录。

[managed-fixture-git.ts](helpers/managed-fixture-git.ts) 仅用真实 Git `fast-import` 批量准备通用夹具的固定初始文件、两个提交和独立 bare remote，再用 `read-tree` 建立真实索引。`fastimport.unpackLimit=0` 只传给这两次准备命令，不写入 Git 配置；不共享对象库、工作树或 slot，也不复用文件身份、锁和凭证。固定文件使用 LF，准备阶段不测试 clean filter 或提交 hook；后续 `commit()`、发布 push/fetch、受管观察与故障注入仍执行原命令。[managed-fixture.test.ts](managed-fixture.test.ts) 检查提交字节/父关系/身份、分支和远端 refs、索引、独立 clone 与后续真实 commit/push，并验证准备失败时仅清理自有目录、保留原始错误及清理错误。checkout 的换行转换仍遵循 Git 配置，tarball 消费者继续覆盖 CRLF 来源。

[managed-budget-fixture.test.ts](managed-budget-fixture.test.ts) 验证预算组件在 Git 不可用时仍可创建真实资源、写入原子元数据，并核对夹具之间的隔离与清理边界。预算夹具每次从空目录生成，不复用旧 `tmp/` 内容。

tarball smoke 使用两个独立仓库：alpha 的同一次公开 Node managed prebuilt check 同时验证 CRLF、内部 junction、精确制品/版本入口上下文及迁移后的链接闭包，再通过实装 CLI recover 验证已停止历史不被重写、未重新安装或执行检查；公开 publish 失败及 CLI retry 保留第二条真实 managed 准备链。beta 通过实装 CLI 执行 workspace check，再提交 managed 配置并验证外来 slot 在安装和应用命令前被拒绝。alpha 核对当前 schema3 宿主证据和真实关闭状态；两者均核对冻结命令环境、锁文件字节、源文件/分支和远端 refs 不变。alpha 保留未跟踪辅助文件，beta 将辅助文件明确写入忽略规则，遵守 workspace 的脏树门禁。真实 postinstall 失败、同 slot/路径重试、失败回执与缓存保留由 managed-resume 专项继续验证。所有云 I/O 连接自有受控边界，不能声明线上生产成功；真实 tarball、两份独立来源与精确版本继续保留。

推送后果矩阵的首次失败由上述阶段worker产生，状态中的intent、身份、scope、终止凭证和失败receipt使用真实生产ManagedSession/原子存储。main拒绝、main已接受但协调器被杀、dev已接受但响应丢失分别保留真实Git时点；失败receipt明确只是阶段输入。丢响应后的第二次发布仍走公开publish，核对归档pendingPush、原终止凭证、dev只推一次和main的新推送。[managed-release-publication.test.ts](managed-release-publication.test.ts) 的双ref代表链保留完整发布成功，再在来源配置改变后通过公开verify执行原冻结验收。协调器失败报告接线由 managed-publication-report 的组件用例承担，真实远端后果与原生停止事实由阶段worker承担；不把阶段receipt当作公开协调器成功，也不在每个远端后果场景重跑整条成功准备链。

[发布输入夹具](helpers/publication-input.ts) 用于候选状态、重新封存、别名、晋升、凭据、退役和完成任务。真实 Git 检出只接收无依赖、无生命周期命令的固定 manifest。准备应用命令继续使用原生监督。来源首次准入、锁释放和元数据存储仍走生产路径，内部阶段复用协议锁夹具。安装、完整日志、进程停止和崩溃有单独真实验证。四种 BLOCKED 查询直接读取各自已有的真实故障回执，查询后检查旧字节及副作用次数。

完整覆盖率使用同一次 Vitest 调用和共享隐藏 worker 池，根据包目录合并文件匹配模式，保留每个包的文件归属和超时；全局 `VITEST_MAX_WORKERS` 不得覆盖每包限额。真实 V8 数据按源码归属拆分，原 Istanbul 命中计数不改，再按包生成报告并沿原发布事务写入；未知来源、缺失项目结果或未支持的覆盖配置直接失败。脚本测试按预算分组，每组持有独立的 owned Job，每个文件继续运行独立 Node CLI，首败或取消不启动下一文件。
