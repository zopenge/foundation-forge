# @openge/forge-process-control-node

## 0.7.2

### Patch Changes

- a4dff49: 在既有终止期限内给予 Windows Job 后代最多五秒的自然退出观察时间，并保留强制清理及空集合证明的预算。

## 0.7.1

### Patch Changes

- d0d07b6: 修复 Windows Job 同时回收多个成员时的关闭证明竞态。完整清单确认某个已退出成员消失后，继续验证其余成员、已持有的进程句柄和最终活跃计数。

## 0.7.0

### Minor Changes

- 78528b4: 公开 `acquireLocalDirectoryLease`，在 Windows x64 和 Linux/glibc x64 上按规范化目录身份持有本机互斥。`forge-release-vercel` 的恢复与退役共用该实现并保留原锁绑定，进程停止证据和远端写入所有权仍独立核验。

## 0.6.1

### Patch Changes

- 10c3226: 为受管发布增加显式 `retire --run-id UUID --abandon-unstarted` 及 SDK `abandonUnstarted` 选项。仅当原 Windows 宿主、首 Git 未绑定身份、持久化空作用域、匹配失败回执和无 SDK 写入副作用等证据全部成立时，才归档原始 UNKNOWN 并允许重新开始；默认恢复和后续开机门禁保持不变。归档后重试仍重新确认原协调者退出。
  
  保留受管进程的首个启动失败分类，并通过有界白名单诊断报告启动失败阶段，避免后续清理错误覆盖最初原因。

## 0.6.0

### Minor Changes

- 3fc34ba: Windows Process Control 支持显式注入 Core 身份 reader，终止及升级前逐次复核，不回退到命令后端。Windows 发布执行显式共用原生启动与终止身份观测，预检计入原命令预算；能力缺失、身份变化、取消及关闭未知仍阻断发布。Windows workspace 执行要求 Windows x64 和已安装的原生预编译能力。

### Patch Changes

- bc9e206: Windows 终止前复用窄身份查询，避免为 PID/start token 复核加载完整 CIM 元数据服务；保留新鲜身份校验、取消、终止策略与失败语义。

## 0.5.0

### Minor Changes

- 7949fbe: 新增显式 Windows 原生进程身份读取器，使用受限进程句柄绑定 PID、创建时间与存活状态，避免逐次启动查询进程；保持取消、身份校验、结构化错误及句柄关闭约束，不引入自动回退。

## 0.4.0

### Minor Changes

- 24b09bf: Windows 自有 Job 在直接命令退出后允许有界自然收尾，持续持有已确认归属的成员实例句柄，并以最终 Job 空集合证明正常关闭。自然收尾最多使用一秒且不超过既有终止预算的一半，剩余关闭阶段共用原截止时间；强制终止可打断已开始的正常收尾，取消、超时、未知身份及强制清理永不升级为正常完成。此变更替代此前发现存活后代立即失败的行为，不按进程名称豁免 console 或其他后代。

## 0.3.0

### Minor Changes

- 47b1bd4: Add explicit OS-owned command scopes, bounded Windows Job and Linux subreaper Providers, and a runner manual authorization gate with durable closure evidence.

### Patch Changes

- Updated dependencies [47b1bd4]
  - @openge/forge-process-control@0.3.0

## 0.2.0

### Minor Changes

- b3db184: 新增独立的 ProcessIdentityReader 窄契约及显式 Windows/POSIX 工厂，仅读取指定 PID 和启动标识。Windows 通过 .NET Process/Console 读取真实创建时间并保留既有 CIM JSON-date token，POSIX 沿用 ps；命令无法启动、权限失败、身份无法确认或无效启动标识均以结构化错误拒绝，不将不确定状态视为进程不存在；完整进程查询与终止接口保持原有行为。

### Patch Changes

- Updated dependencies [b3db184]
  - @openge/forge-process-control@0.2.0

## 0.1.0

### Minor Changes

- 90357aa: Add domain-neutral archive, streaming protocol, workspace graph, and process control capabilities with explicit Providers. Process control includes process inspection and separate single-process and process-tree termination, while pnpm workspace discovery handles nested containers and overlapping patterns.

### Patch Changes

- Updated dependencies [90357aa]
  - @openge/forge-process-control@0.1.0

## 0.1.0-rc.2

### Minor Changes

- Add Windows and Posix process enumeration and explicit single-process termination.

## 0.1.0-rc.1

### Minor Changes

- Publish the first Trusted Publishing release candidate after registry bootstrap.

## 0.1.0-rc.0

### Minor Changes

- Add explicit Windows and Posix process discovery and termination providers.
