# 维护者发布手册

Foundation Forge 通过 GitHub Actions 和 npm Trusted Publishing 发布。常规
release candidate 与稳定版本只使用短期 OIDC 身份并生成 npm provenance，
不使用长期 `NPM_TOKEN`。除首次创建 npm package 外，不应在本地直接执行
`npm publish`。

## 自动发布总览

**默认规则：代码合并并 push 到 `main` 后，`release.yml` 会自动触发 Release workflow；不要再从本地手工接管常规发布。**

| 场景 | `main` push 后的自动行为 | 维护者需要做什么 |
| --- | --- | --- |
| 已存在于 npm 的 package，且还有 Changeset | `changesets/action@v2` 自动创建或更新 `Version Packages` PR | Review 并合并 Version PR；合并产生新的 `main` push 后，workflow 自动执行 `pnpm release`、推 tag 并创建 GitHub Release |
| 已存在于 npm 的 package，Version PR 已合并 | Release workflow 自动发布 manifest 中 registry 尚不存在的稳定版本到 `latest` | 只核验 workflow、registry、provenance、tag 和 clean consumer；不要本地执行 `release` |
| 明确需要额外 prerelease RC | 普通 `main` push 不执行 `release:next`；`workflow_dispatch` 才走 `next` 发布路径 | 只有明确要发布 `next` RC 时才使用 `release:request-next` / `release:dispatch-next` |
| **首次创建的新 package** | `main` push 仍会自动运行 Changesets，且可能把新包纳入 `Version Packages` PR；但 npm 中尚无 package，也就无法预先配置 Trusted Publisher | **这是唯一 bootstrap 例外**：在合并会触发首次正式 publish 的 Version PR 前，先执行一次 `release:bootstrap`；完成后立即回到上述 `main` / Version PR 自动流程 |

Release workflow 在 Changesets 之前会对 canonical npm registry 执行一次只读检测。如果发现从未发布的 package，会明确输出 `FIRST_PUBLISH_REQUIRED` 并写入 GitHub step summary，但这个只读检测不会自动使用长期 npm token、不会自动 bootstrap，也不会阻止 Changesets 继续更新 `Version Packages` PR。

真正的安全门在 `publish-if-needed.mjs` 内：任何非 bootstrap 的 publish 路径都会再次检查 registry。只要还有未 bootstrap 的 package，就会在 pack 和 `npm publish` 之前以 `FIRST_PUBLISH_REQUIRED` fail closed。因此即使过早合并 Version PR，也不会把全新 package 通过 Trusted Publishing 误发布。

如果这个只读 reporter 自身因 registry 网络抖动无法完成判断，它会降级为 `FIRST_PUBLISH_UNKNOWN` 警告，并且 workflow 对该步骤设置 `continue-on-error`。这只是可用性降级，不是安全降级；后续真正进入 publish 时仍会重新查 registry 并执行 hard gate。

因此，“更新 `main` 会自动发布”是本仓库的常规发布模型；`release:bootstrap` 不是日常发布入口，
更不能因为一次 `main` push 就主动执行。只有同时确认 **package 在 canonical npm registry 不存在**、
**它确实是首次创建的新 package** 时，才进入 bootstrap。自动 workflow 成功但只是更新了
`Version Packages` PR，也不能误判为 package 已经发布；应同时检查 registry 和 PR 状态。

## Release 调度与仅验收入口

Release 使用标准 `ubuntu-latest` runner、固定 Node.js `24.22.2` 和 pnpm `10.33.2`。
根测试预算为四槽，沿用完整检查已有的流水线与共享预算；全部测试、覆盖率、真实
tarball、浏览器边界、独立消费者、取消和资源收尾断言继续执行。运行日志记录实际
CPU、可用并行度、内存和磁盘，性能比较还须核对 runner 镜像及依赖缓存命中状态。
四槽与六槽覆盖率同时等待脚本完成和真实消费者安装完成，避免安装写入与短时限
文件系统回归重叠；脚本仍可与打包重叠，安装就绪后才允许覆盖率预约测试预算。

显式手动运行 Release 时，可选择 `validation-only=true`，并指定待验收的开发分支。
此入口在相同环境执行 `pnpm check:full`、`pnpm check` 及独立 full 收据核验，
不会进入 prerelease、Changesets、tag 或 npm publish 步骤。默认值为 `false`，
原有 main push 稳定发布及 main 手动 next 发布路径保持原门禁。

仅验收运行只证明完整检查和收据，不证明真实发布成功，也不包含 publish、tag、
provenance 或 GitHub Release 的耗时。整条发行的十分钟目标必须以实际新版本
发行的 workflow 创建时间至最后必需 job 完成时间核验，同时单列队列、环境准备
和 full 墙钟；不能用阶段累计时间或仅验收结果替代。

## 仓库配置

- GitHub App 只安装在 Foundation Forge 仓库，权限限定为 **Contents: Read and
  write** 与 **Pull requests: Read and write**。仓库 Actions Variable
  `RELEASE_APP_CLIENT_ID` 保存 App client ID；现有 GitHub `npm` environment 的
  secret `RELEASE_APP_PRIVATE_KEY` 保存 App private key。不要把 private key 放进
  仓库 secret、变量、文件或日志。
- GitHub `npm` environment 存在，并应用维护者审批策略。Release job 通过该
  environment 读取 private key；配置缺失时，workflow 会在创建 token 和运行
  Changesets 前明确失败，只报告缺失的配置名称，不输出配置值。
- 每个公开 package 信任 release policy 指定的 GitHub repository、
  `release.yml` workflow 和 `npm` environment，且具有 publish 权限。
- Release workflow 保留 `contents: write`、`pull-requests: write` 和
  `id-token: write`，且不读取 npm publishing token。
- `main` push 路径用 `actions/create-github-app-token@v3` 创建仅限当前仓库的短期
  installation token，并把它显式传给 `changesets/action@v2`。token 只请求
  contents 与 pull requests 写权限，并在 job 结束时由 action 撤销；此路径不回退到
  默认 `GITHUB_TOKEN`。

凭据职责保持分离：checkout 使用 workflow token 完成源码读取，手工
`workflow_dispatch` 路径仍用它推送脚本生成的 tag；Changesets 创建版本 commit、
分支、`Version Packages` PR、tag 与 GitHub Release 时使用仓库范围的 App token；
npm publish 继续只使用 `npm` environment 约束的 OIDC Trusted Publishing。

配置完成后的发布事件验收应由一次新的 `main` push 触发，确认 Release workflow
生成或更新 `Version Packages` PR。独立 CI 只由维护者显式手动启动，使用 Node 24
运行 Linux 和 Windows 的公共门禁与完整覆盖率汇总。不通过关闭或重开 PR、手工批准或跳过 CI 来制造成功。定向重跑、分片设置和结果复用遵循[验证契约](validation.md#ci-公共门禁与覆盖率分片)。
本地 YAML 与测试通过只能证明配置结构和凭据映射正确，不能替代这次 GitHub 事件验收。

仓库、package、版本、public exports、内部依赖和发布顺序均从 workspace、
manifest 与 Git 元数据推导。只有 workflow、environment、发布分支、npm
trust CLI 版本和轮询时限等不可推导策略保留在 release policy 中。

## 新机器检出与独立使用

开发与发布使用版本控制中的脚本，不需要 Codex、编辑器插件或历史会话的临时启动器。
新机器先安装 Git、满足根 `engines.node` 的正常 Node.js 和 `packageManager`
指定版本的 pnpm，在克隆的仓库根执行：

```sh
pnpm install --frozen-lockfile
pnpm check:full
pnpm check
```

首次完整检查会从源码生成 dist、真实 tarball、测试 fixture 和验证缓存，不需要复制
另一台机器的 `node_modules`、dist 或 `tmp/`。正常安装需要访问依赖源；包管理器的
持久 store 可复用，缺失依赖仍由锁文件安装。Git 历史及发布 tag 应完整获取，
不能把只含源码的压缩包当作可发布的 Git checkout。

`pnpm check` 是 quick 入口，缓存缺失或变更范围要求全量时会返回 `FULL_CHECK_REQUIRED`；此时显式执行 `pnpm check:full`，通过后再运行 quick。不要为满足检查手工预置缓存或复制旧收据。

新机器发布还需要维护者自己的 GitHub 访问权限；首次 bootstrap 需要 npm 登录和
真实交互终端，可使用默认掩码 OTP 或显式网页授权。常规稳定版继续由合并 Changesets 版本 PR 后的 workflow
发布，依赖仓库 App、npm environment 和 Trusted Publisher 配置。上述权限与审批
不会由本地命令跳过，也不需要 AI 工具代为执行。

`tmp/` 仅保存可重建的过程材料，不是首次开发或发布所需的预置输入。发布锁及续验报告保存在明确的持久目录 `state/release/`，不能随临时清理删除。
`release:resume` 续验一个中断操作时，必须保留该操作的持久报告并匹配其源码及
验证环境。新 checkout 没有旧报告时，不应伪造报告或再次 publish；先用
`release:verify --mode <模式>` 回读已发布状态，需要补齐 Trusted Publisher 时使用
`release:configure-trusted-publishers --package <包名>`。这类重新验证不等同于恢复
原操作报告，也不能推断未知的 publish 副作用已经成功。

## 控制台命令

日常操作使用以下根 package 命令，不需要修改 `PATH` 或设置临时 Node 路径：

- `pnpm release:request-next`：检查当前 `main`、复用或派发当前 commit 的
  prerelease workflow、等待结束，并验证 registry、provenance、tag 和真实
  consumer。失败的同 commit workflow 只有传入 `--retry` 才会重新派发。
- `pnpm release:dispatch-next`：只完成安全预检和 workflow 派发/复用，适合
  分步排障。
- `pnpm release:status --sha <commit>`：读取精确 commit 的 run、jobs 和
  steps；追加 `--logs` 时通过 Git Credential Manager 读取并脱敏筛选失败日志。
- `pnpm release:verify --mode next|stable|bootstrap`：独立执行 registry
  验证；可重复传入 `--package <name>` 缩小范围。
- `pnpm release:resume --report <报告路径>`：核对原源码、精确版本与环境后续验，
  仅补齐 bootstrap 的 Trusted Publisher 和 registry/consumer 验证，不会再次
  publish、派发 workflow 或创建、移动 Git tag。
- `pnpm release:configure-trusted-publishers`：幂等检查所有公开 package，
  仅配置缺失项；也可重复传入 `--package <name>`。OTP 掩码读取且不会写入
  参数、Git、文件或日志。

pnpm 脚本参数直接写在命令后，不添加额外的 `--`。例如
`pnpm release:verify --mode bootstrap --package <name>`；多写的 `--` 会被传入
发布脚本并触发 `unknown argument: --`。

`release:next` 和 `release` 是 workflow 内部的实际 publish 命令。维护者从
本地请求 RC 时应使用 `release:request-next`，不要用关闭 provenance 的方式
直接运行内部命令。

## 发布后的等待、报告与续验

需要单独诊断 registry 可见性时，可使用 [npm 只读核验](../packages/release-tooling/npm-registry.md)。标签已经指向目标版本、元数据中的摘要匹配、实际下载的归档通过核验是三种不同的证据。仅标签可见时继续观察，不能据此重新上传。核验失败或结果未知时，不得推断包不存在。

仓库自动化仍独立执行首发检查。提示性探测不确定时报告 `FIRST_PUBLISH_UNKNOWN` 并继续，确认缺包时报告 `FIRST_PUBLISH_REQUIRED`。所有常规发布入口都必须在打包与发布前重新检查 canonical registry，无法确认时停止。单包只读检查不能替代来源证明、Git 标签和隔离消费者验收。

Bootstrap 将 npm publish、Trusted Publisher、registry 和 consumer 分阶段记录。
只有全部必需阶段通过才输出“发布验证完成”；消费者失败时仍返回非零，但会明确
保留已经发布成功的包版本和完成阶段，不再统一称为 publisher 失败。

发布后同时检查完整元数据、pnpm 安装用精简元数据和 tarball integrity，包括
scoped package 的实际 URL 编码。元数据等待与安装共享默认十分钟传播预算，
退避间隔依次为 2、4、8、15 秒，此后保持 15 秒；单次 HTTP 请求最多三十秒且
不超过剩余预算，安装子进程也受剩余预算约束。

仅对已确认发布包的暂时缺包、限流、服务端临时错误和可恢复网络错误重试。
认证失败、完整性错误、安装配置错误、生命周期脚本失败、导入和 smoke 失败立即
结束；已经开始生命周期脚本的安装不会自动重试。安装成功后再执行 public exports、
CLI 和 smoke 检查。registry consumer 不使用 prefer-offline，也不会清理共享 store
或强制重装；它使用无发布凭据的独立配置，真实安装公开 registry 的精确版本。

指定 `--package` 后，元数据、安装与 smoke 都只包含目标包和 workspace 依赖图
的传递闭包。目标包仍须通过 dist-tag、Git tag 与适用的 provenance 检查；依赖包
验证精确版本和 tarball，不要求其当前 dist-tag 与本次发布模式相同。完整
`pnpm check:full` 的全仓验收范围不变。

每次 bootstrap 或独立 registry 验证会在忽略的 `state/release/` 下保存 JSON 报告。
报告绑定源码 commit、验证输入指纹、包名、版本与依赖闭包；原子更新阶段状态，
保存脱敏首错和最近一次错误。独立 `release:verify` 保持 registry/consumer 验证
语义，将 Trusted Publisher 标为 `not-required`；bootstrap 报告则要求回读并补齐
该阶段。报告不是跳过外部检查的授权，续验仍会回读 registry、dist-tag 和 Git tag。

升级目录约定前，未结束的发布或续验须先使用原 checkout 和原工具完成，并核对原活动锁；旧临时目录中的报告和锁不自动迁移，也不作为新 `state/release/` 的输入。不要通过复制报告或重写绑定来继续未知发布副作用。

失败时直接复制输出中的命令，例如：

```sh
pnpm release:resume --report state/release/<报告文件名>.json
```

续验不要求重新执行已通过的源码检查，但必须匹配报告的源码、依赖和运行环境。
源码或包版本变化、dist-tag 已切换、报告损坏、publish 结果未知时会明确阻断，
不会改用当前 manifest、重发版本或猜测 tag。进程突然退出后，报告中 `started`
的 publish 视为未确认，必须先核实实际外部状态；没有报告的历史失败仍按下文的
分步恢复方法处理。

发布与续验通过 `state/release/active.lock` 防止并发操作相同发布与续验资源。遗留锁不会
被自动抢占：先核实其中的 PID、启动时间、原日志和报告，确认原操作不在运行后
再按工作区资源规则精确处理。消费者临时目录在正常完成或捕获失败后回收，小型
报告保留；进程被强制终止后的临时目录在确认无运行任务后可回收。

默认 OTP 仍只在掩码终端输入，只有缺少 Trusted Publisher 配置时才再次读取。
续验也可追加 `--auth-mode web`，仅改变缺失配置的认证交互，不重新 publish。
pnpm 专属设置保存在 `pnpm-workspace.yaml`，npm 子进程过滤已识别的 pnpm
环境注入项，同时保留认证、代理、TLS 和 OIDC 配置，不通过隐藏 warning 治理日志。

## 显式发布额外 release candidate

这一节只用于维护者**明确需要额外 `next` RC** 的情况，不是常规 `main` 发布流程。
普通功能变更应优先让 `main` push、Changesets Version PR 和稳定发布自动化接管。

1. 将变更 package 设置为目标 prerelease 版本，并为最终稳定发布保留
   Changeset。
2. 将经过 review 的 commit 合并并推送到 `main`。
3. 在干净、与 `origin/main` 完全一致的本地 `main` 执行：

   ```sh
   pnpm release:request-next
   ```

4. 命令会确认至少存在一个 prerelease、所有 package 已完成 bootstrap、只发布
   registry 缺失的版本，并等待完整验证通过。

同一 commit 的操作是幂等的：排队或运行中的 workflow 会被接管，成功 run 会
直接进入验证，失败 run 不会静默重派。已存在的 package 版本必须已经具有对应
Git tag；工具不会猜测 tag 应指向哪个 commit。

## 发布稳定版本

1. Review Changesets Version PR，确认版本、changelog、内部依赖范围和 package
   集合。
2. 将 Version PR 合并到 `main`。
3. push 触发的 Release workflow 执行 `pnpm release`，把缺失稳定版本发布到
   `latest`，生成 provenance，并通过 Changesets v2 `CHANGESETS_OUTPUT`
   NDJSON 上报新 tag。
4. workflow 结束后运行 `pnpm release:verify --mode stable`；验证通过前不迁移
   consumer。

不得手工发布稳定版本，也不得让 prerelease workflow 处理尚未发布的稳定
manifest；release guard 会拒绝该状态。

## 首次 bootstrap 新 package

npm package 存在之前无法配置 Trusted Publisher，因此首个版本是唯一例外：

1. 新 package 必须是 `0.1.0-rc.0`，位于经过 review 且干净的 `main`。
2. 执行：

   ```sh
   pnpm release:bootstrap
   ```

3. 完整检查后，命令掩码读取 OTP 并只发布 registry 中从未存在的 `rc.0`；随后
   等待 canonical registry，针对本次 package 幂等配置 Trusted Publisher，
   再执行 bootstrap 模式的 tag、integrity、tarball 与真实 consumer 验证。
   Trusted Publisher 阶段可能因 OTP 有效期而再次提示验证码。
4. Bootstrap 验证完成后，**回到自动发布主路径**：继续 review 当前 `Version Packages` PR，
   确认它生成的稳定版本、changelog 和内部依赖，再合并到 `main`；新的 `main` push 会自动
   通过 Trusted Publishing 发布稳定版本。只有明确还需要额外 RC 时，才手工准备
   `0.1.0-rc.1` 并使用上一节的 `release:request-next`。Consumer 不得采用 bootstrap `rc.0`。

`release:bootstrap` 是唯一允许省略 provenance 的发布路径。若本地普通发布出现
`Automatic provenance generation not supported for provider: null`，说明误用了
workflow 内部命令，不得通过全局关闭 provenance 绕过。

### 使用手机完成网页二次验证

需要从另一台设备完成 npm 二次验证时，在真实交互终端显式启用网页模式：

```sh
pnpm release:bootstrap --auth-mode web
pnpm release:configure-trusted-publishers --package <包名> --auth-mode web
pnpm release:resume --report state/release/<报告文件名>.json --auth-mode web
```

这些是不同场景的入口，不应依次重复执行。首次创建使用 bootstrap；已确认发布且
保留原报告时使用 resume；独立补齐配置时使用 configure-trusted-publishers。
省略 `--auth-mode` 或传入 `otp` 保留默认掩码 OTP 行为。

网页模式由 npm 官方 CLI 处理 `--auth-type=web`，通过 `--browser=false` 直接显示
官方授权链接，不需要在电脑上按回车打开浏览器。用手机打开终端本次显示的 npm
官方链接并完成二次验证；发布与 Trusted Publisher 配置可能各自要求授权。
链接过期或授权取消时保留失败阶段和首错，不自动重试发布；先回读实际状态及报告，
发布副作用未知时按原门禁阻断。npm 登录成功不等同于发布二次验证已完成。

输入和输出都必须是实际 TTY，不能把命令输出重定向到日志；不伪造 TTY、不把 OTP
或 token 复制到聊天。网页模式不调用仓库的数字 OTP 读取器，但 npm 的服务端挑战
仍由 npm CLI 决定：如果它转而显示终端 OTP 提示，请取消，改用默认掩码入口；不要
在 npm 原生明文提示中输入验证码。支持网页授权的前提与交互见
[npm 官方二次验证文档](https://docs.npmjs.com/accessing-npm-using-2fa/)。

网页写入关闭 JSON 输出，确保链接立即显示；配置写入退出后，再通过独立 JSON
回读确认目标 Trusted Publisher 及 `createPackage` 发布权限；缺失权限、空权限或
只有 `createStagedPackage` 均不会被判为就绪。授权链接只用于实时交互，失败报告对 npm 授权
链接、OTP 和已识别 token 脱敏。此选项不会引入长期 token，也不会改变正常的
`main` / Version Packages 自动发布入口、首次包资格、源码、tag 或消费者验证门禁。

## 已固化的故障经验

### 启动前快速定位

| 现象 | 已确认原因 | 正确处理与成功判据 |
| --- | --- | --- |
| PowerShell 或 Node 在执行脚本前报告 CET 不兼容 | 运行时或工具宿主与系统 CET 支持不匹配 | 使用满足 engine 的正常系统安装；先核对 Node 与 pnpm 内的 Node 版本，不反复启动同一失败宿主 |
| 原生 cmd 连 `/c ver` 都报告路径语法错误 | 本环境中的 cmd 可执行文件绝对路径使用了正斜杠 | 用 `win32.normalize(ComSpec)` 生成反斜杠路径；先确认 `/d /c ver` 成功 |
| 完整检查结束后仍无法输入 OTP | 标准输入连接到了 pipe，而不是真实控制台 | 打开独立交互窗口并继承 stdin；实际看到掩码提示后才算启动成功 |
| pnpm 脚本报 `unknown argument: --` | 额外的 `--` 被原样转交给严格参数解析器 | 直接使用 `pnpm release:verify --mode bootstrap` 等命令，再追加所需参数 |
| 包已发布，但 bootstrap 报旧版本缺 Git tag | 发布阶段按顺序校验既有版本，历史 tag 不完整 | 保留已发布包，查明旧 tag 的来源；按明确包列表完成 Trusted Publisher 和 bootstrap 验证 |
| publish 成功且 tarball 可下载，但安装暂时 404 | 完整元数据与安装精简元数据可能尚未同时传播 | 工具在预算内等待并重试安装；超时后使用原报告续验，不重复 publish |

启动器退出码只证明启动命令执行完成。认证成功必须由 Trusted Publisher 回读确认，
发布成功必须由下文的 registry、provenance、tag 和真实 consumer 验证共同确认。

### Node、pnpm 与 Windows CET

根 manifest 的 Node engine 是硬门禁。命令会使用当前 Node 启动从 pnpm/npm
shim 解析出的 JavaScript CLI，并始终使用 `shell: false`。Windows 下
`spawn('pnpm.cmd', args, { shell: false })` 会产生 `spawn EINVAL`；改用
`shell: true` 又会引入参数注入风险，因此两者都不使用。

如果当前 Node 本身报告 Windows 不支持 CET，应在系统级 Node 管理器中切换到
满足 `engines.node` 的正常安装，并确认 `node --version` 与
`pnpm exec node --version` 一致。不要把一次性的运行时目录塞到 `PATH` 前部。

### 无交互安装等待重装确认

先核对仓库 `packageManager`、实际 `pnpm --version` 和现有
`node_modules/.modules.yaml` 的 `packageManager`。同一机器可能同时装有多个 pnpm；
本次遇到 `%APPDATA%/npm` 中的 pnpm 8.6.11 被选中，而现有依赖目录由 10.33.2
生成，安装因 `node_modules will be removed and reinstalled` 确认而停住。
应使用与仓库及依赖目录匹配的正常安装入口，不把“能执行 pnpm”当成版本正确。

先读取日志确认真正的等待点，再决定是否停止本次自有安装进程。非交互安装在确认
工具版本、目标工作目录和锁文件预期后，可只给该安装子进程传入 `CI=true`；新增或
更新依赖完成后，再执行 `pnpm install --frozen-lockfile` 验证可重复安装。
OTP 步骤仍连接真实交互终端。不得同时启动多次安装去试探，也不得把配置了第三方
registry 本身当作镜像故障证据；只有实际 HTTP 错误或版本查询差异才能支持该判断。

自动化 REPL 中只观察未完成的 Promise，无法区分等待交互、缓冲输出和进程失败。
长命令宜用 `spawn`，将 stdout/stderr 直接写入已打开的日志文件描述符，并在
`close` 事件写入退出码和完成状态。读取日志与状态文件后再继续依赖它的测试；
PID 已生成或日志没有新行都不能代替退出状态。

### Windows 交互式 OTP 终端

Bootstrap 与 Trusted Publisher 配置必须连接真实控制台的标准输入。普通工具进程的
stdin pipe 不能用于掩码读取；不要为绕过这个要求伪造 isTTY，也不要把验证码写进
聊天、命令参数、脚本、环境配置文件或日志。

在 Windows Terminal、PowerShell 或 cmd 的正常交互窗口中进入仓库根，确认当前
发布 commit 位于干净、已推送的 main，再直接执行：

```powershell
node --version
pnpm --version
pnpm exec node --version
pnpm release:bootstrap
```

Node 与 pnpm 版本应满足根 manifest；不需要生成 `.cmd`、`.cjs` 包装文件，
不需要复制本机运行时路径。仓库的 `scripts/package-manager-command.mjs` 负责
从正常安装解析包管理器入口。默认模式应实际显示掩码 OTP 提示；网页模式应实际
显示 npm 官方授权链接。完整检查通过或进程已经启动不能代替交互可用性的确认。

已有部分发布时，使用原报告的 `release:resume` 命令或下文分步恢复入口。
进程最终退出码、阶段报告和 registry 回读共同决定结果；不要仅凭窗口打开或
出现 OTP 提示认定发布完成。

### Bootstrap 已发布部分 package 后中断

先读取 canonical registry 确认哪些目标版本已经存在，并保留成功发布时生成的
Git tag 和源 commit。已发布版本不能再次 publish，也不能把对应 tag 移到当前 HEAD。

若失败发生在既有 package 的缺失 tag 校验，先检查远端 tag；仅在有可信源 commit
证据时恢复。缺少 provenance、gitHead 或原始发布记录时，不得猜测旧 tag。
已成功创建的新 package 可继续按明确的 --package 列表配置 Trusted Publisher，
再执行 release:verify --mode bootstrap 的同一目标列表，完成尚未执行的阶段。
随后为本次改动准备下一版 RC，经 main workflow 发布并验证新版本的 provenance 与 tag。
旧版元数据缺口必须保留在交付证据中，不得将其描述为已修复。

### workflow 在 publish 之前失败

先运行 `pnpm release:status --sha <commit> --logs`，查看失败步骤和最早的实际错误。
日志摘要会去除终端控制码，并保留测试失败、断言位置、编译错误及有限的后续上下文，
同时继续脱敏 npm 和 GitHub 凭据。只有 `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`
或退出码不能说明根因，也不能据此要求用户重新输入 OTP。

`release:next` 先执行完整 `pnpm check:full`，检查失败时尚未调用 publish。修复前仍应
核对 registry，区分尚未发布与部分发布。代码或测试需要修复时，提交并推送新 commit
后重新运行 `pnpm release:request-next`；只有确认同一 commit 可以安全重试时才使用
`pnpm release:request-next --retry`。不得跳过门禁或重新发布已经存在的版本。

Linux 的进程退出检查不能把 `SIGKILL` 已发送等同于 PID 已回收：进程可能短暂处于
`Z` 状态，`process.kill(pid, 0)` 此时仍成功。对于文档已允许系统继续完成 teardown
的失败结果，测试应在独立、有限的清理等待期内确认 PID 最终消失；不能修改返回契约
或跳过清理断言来消除失败。测试使用的 marker 目录也必须在启动子进程前自行创建，
并在结束后清理；不得依赖开发机已经存在的 `tmp/logs` 等目录。

### WSL 验证找不到 Node

Windows 上能运行 Node 不代表默认 WSL 发行版内也能运行。`wsl -- node --version`
返回 command not found 或 exit 127 时，先确认已配置的验证发行版，再在该发行版
核对已有 Node 入口与版本；不要反复尝试同一个不存在的默认入口。后续命令应显式
使用同一发行版、同一已验证的 Linux Node 入口，并保留仓库工作目录。已存在可用的
验证运行时就直接复用，不因 PATH 缺项重复下载或安装。具体本机入口与版本保存在
忽略的验证报告，公开手册只保留可重复的定位步骤。

### bootstrap 自动生成 `latest`

npm 创建全新 package 时要求存在 `latest`，即使明确以 `--tag next` 发布
`rc.0`，也可能同时生成 `next` 与 `latest`。这是 npm 的合法初始状态；不要调用
dist-tag DELETE 删除唯一的 `latest`，该操作会返回 HTTP 400。后续稳定版本会
自然接管 `latest`。

### npm trust 的输出并非单一 JSON

npm 可能在标准输出中连续写出多个 JSON document，并在标准错误中写出来自
pnpm `.npmrc` 的配置 warning。正式脚本会提取完整 JSON documents、先读取现有
配置、跳过匹配项、只创建缺失项，再重新读取确认。不要复制临时的单次
`JSON.parse(stdout)` 脚本。

读取配置本身也可能要求二次验证。网页模式收到 npm 明确的 `EOTP` 后，会让官方
`npm trust list` 连接真实终端显示授权链接，再独立读取 JSON 确认配置；不会把交互
输出当成验证成功。每次读取最多进行一次网页授权及一次回读，仍失败就保留阶段报告
并退出。默认模式则使用掩码 OTP。普通认证拒绝、权限错误和服务错误不会触发这条
恢复路径，也不需要反复 `npm login`。授权链接及回调标识不会写入发布报告。

### canonical registry 与镜像延迟

发布验证只读取根 `.npmrc` 指向的 `https://registry.npmjs.org`。第三方镜像可能
在 metadata 已出现后仍无法下载 tarball，或长时间看不到新版本；镜像延迟不能
作为重新 publish、改版本或移动 dist-tag 的理由。工具会分别轮询 metadata 与
tarball、验证 `dist.integrity`，超时后保留原发布结论并报告传播失败。

### prerelease 内部依赖

发布顺序由 `dependencies`、`devDependencies`、`optionalDependencies` 与
`peerDependencies` 的 workspace 图确定，dependency 永远先于 dependant。真实
consumer 会为全部 workspace package 自动生成精确 dependencies 和 overrides，
避免刚发布的 Provider 因 registry 尚未出现其 prerelease Core 而解析失败。

## 验证标准

每个目标 package/version 必须同时满足：

- canonical registry metadata 已包含该版本；
- `next` 或 `latest` 指向目标版本；bootstrap `rc.0` 允许同时占用两者；
- tarball 可下载且内容与 `dist.integrity` 一致；
- workflow 发布具有 SLSA v1 provenance，且 package、version、digest、repository、
  workflow、ref 和 commit 全部匹配；
- 对应 `<package>@<version>` tag 存在并指向 provenance commit；
- clean consumer 能安装 registry 精确版本、导入所有显式 public exports、执行
  自动发现的 package consumer smoke 和 CLI fixtures。

成功的 workflow 本身不是发布成功的充分证据。上述验证全部通过后，才允许迁移
consumer。

## 失败规则

- Actions 无法创建或更新 Version PR 时，先检查仓库 Actions 权限，不要修改
  publish 认证模型。
- `npm trust` 不可用时，使用 release policy 固定的 npm trust CLI；不要引入
  npm token。
- 手动 prerelease 缺 tag 时，确认 workflow 使用 `git push origin --tags`；
  `--follow-tags` 不会推送脚本创建的 lightweight tag。
- Changesets Action 无法读取 `CHANGESETS_OUTPUT` 时，publish 可能已成功但 tag
  和 GitHub Release 未完成。脚本必须为每个新版本写入：

  ```json
  {"type":"git-tag","tag":"@openge/example@1.2.3","packageName":"@openge/example"}
  ```

  必须从 provenance 恢复精确 source commit 后再修复 tag，不得把已发布版本绑定
  到当前 commit。
- package、provenance、tarball、tag 或 consumer 任一验证失败时，停止下游迁移；
  修复根因后重跑幂等流程，不得 unpublish 或静默移动 dist-tag。
