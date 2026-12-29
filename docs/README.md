# Foundation Forge 中文文档

这里是 Foundation Forge 的中文使用文档入口。仓库提供领域中立、可独立安装的 TypeScript 基础能力；具体 package 的完整用法以 `docs/packages/` 下对应页面为准。

## 按问题查找能力

| 你要解决的问题 | 能力域 |
| --- | --- |
| 回环监听、HTTP(S) 显式代理、Peer 连接、发现、libp2p 或 WebSocket rendezvous | [网络](packages/networking/README.md) |
| 限制批次并发数、按键共享异步任务、等待已登记的任务结束 | [并发控制](packages/concurrency/README.md) |
| JSON 原文重复键检测、确定性序列化、有界字节流、JSON Lines 和 SSE | [数据格式与流式协议](packages/data-formats/README.md) |
| 钱包挑战、EVM 签名验证和浏览器钱包连接 | [钱包认证](packages/wallet-authentication/README.md) |
| 核验支付凭证与 EVM 原生资产转账 | [支付凭证核验](packages/payment-verification/README.md) |
| 路径安全、单文件快照、完整性、HTTP 续传、TAR 和 ZIP 归档、生成物、配置包 | [制品与文件安全](packages/artifacts/README.md) |
| Git 文件发现、目录树比较、祖先判断、上下文规划、文本完整性、确定性源码快照 | [仓库工具](packages/repository-tooling/README.md) |
| 异步工作区文件系统、Workspace 依赖图、pnpm 读取与循环检查 | [Workspace 工具](packages/workspace-tooling/README.md) |
| 进程发现、终止与受控命令执行 | [进程与命令执行](packages/process-execution/README.md) |
| npm 版本状态与归档核验、固定 Git 提交发布、Vercel 生产部署与域名复核 | [发布工具与生产复核](packages/release-tooling/README.md) |

## 参与开发与维护

使用现有能力时，从上表进入能力域，按需求选包，再打开该包的中文页。包名、公开子路径和类型目标以包清单为准。只有子入口的包必须显式导入相应路径。

示例中的 `declare const` 表示调用方需要提供的真实输入，执行前用相同类型的值或已初始化的资源替换。涉及写入、发布或连接外部服务的调用需先确认目标和授权。

| 任务 | 先读 |
| --- | --- |
| 判断能否入库、扩展现有包还是新增 Provider | [架构边界与设计决策](architecture/boundaries.md) |
| 修改代码、补回归或准备交付 | [仓库约定](../AGENTS.md)与[验证手册](maintenance/validation.md) |
| 排查 Windows 窗口、取消和进程收尾 | [Windows 验收](maintenance/windows-checks.md) |
| 手动 CI 验收、覆盖率分片或汇总 | [CI 手册](maintenance/ci.md) |
| 准备可复现的 A/B 任务和核对评测收据 | [评测手册](maintenance/ab-evaluation.md) |
| 发布本仓库的 npm 包、核验或续验 | [维护者发布手册](maintenance/releases.md) |

新增公开包时，在 `docs/packages/<能力域>/<包目录名>.md` 写明安装、适用环境、公开入口、最小调用、失败语义和限制。能力域 README 直接链接单包页，公共约定留在 Core 页面，Provider 页面说明差异。专题页由相关包链接。
