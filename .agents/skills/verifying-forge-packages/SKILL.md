---
name: verifying-forge-packages
description: 验证 Foundation Forge 包、调整 exports 或 browserExports、编写真实 tarball 消费与 CLI 测试、排查类型或安装问题，或选择 quick 与 full 验收范围时使用。
---

# 验证包交付

先确认改动影响的公开行为与运行环境。核对目标包 `package.json`、`package.verify.json`、对应测试和包内 `package-consumer/verify.mjs`（如有）。发现逻辑见[工作区模型](../../../scripts/packages/workspace-packages.mjs)和[包验证器](../../../scripts/packages/package-verification.mjs)。

## 按入口确定证据

| 变更 | 验证方式 | 常见漏项 |
| --- | --- | --- |
| 公开导出或类型 | 按 `exports` 每个键核对 import 与 types 指向的实际出包文件，从隔离安装解析声明 | [WebSocket](../../../docs/packages/networking/peer-network-websocket.md) 只有子入口，不能凭包名推断根导入 |
| 浏览器或 Node 实现 | 核对 `browserExports` 覆盖全部可用子路径，跟踪打包后传递导入 | 根入口和 `/memory` 的平台范围可能不同。静态导入检查不能证明浏览器存储或权限行为 |
| SDK 运行行为 | 单测覆盖边界值，组件覆盖协议分支，真实集成覆盖接线，tarball 消费从公开入口验证代表路径 | 消费代码不得引用仓库源码或依赖工作区提升 |
| CLI | 有 `bin` 时提供包内消费脚本，运行安装得到的命令 | 校验成功和失败的退出码、标准输出、错误输出及副作用 |
| 文件、连接、进程 | 验证成功、首败、超时、取消、重复释放与未确认结果 | 检查资源所有者及关闭证据，外层退出不能证明后代关闭 |

默认导入检查只加载运行时入口，消费者类型需要包内脚本显式编译。对照[消费执行器](../../../scripts/packages/package-consumer-runner.mjs)和[工作区文件系统的真实消费示例](../../../packages/workspace-fs/package-consumer/verify.mjs)核对复制范围、编译与断言。

额外工作区包仅用于消费验证时由本包 `consumerDependencies` 声明。需要声明消费时使用验证器提供的 `PACKAGE_CONSUMER_TYPESCRIPT`，让类型 fixture 从消费目录解析安装包。不要在中央脚本列举包或用源码别名绕过打包。

## 选择检查

- 迭代从改动对应的最小回归开始。修改测试边界要证明原失败仍会被捕获。
- 需要实际打包、导入、浏览器依赖及 smoke 证据时执行 `pnpm pack:check`，或复用同一候选的完整验收。
- 本地执行定向回归，有基线时用 `pnpm check` 获取快速反馈。完整验收优先使用已授权的[手动 CI](../../../docs/maintenance/ci.md#手动-ci-验收)。出现 `FULL_CHECK_REQUIRED` 时按[验证手册](../../../docs/maintenance/validation.md)选择验收方式。核对候选 SHA、未运行清单、首个失败与异步收尾。
- 核对消费者安装和公开导入成功后，再判断是否覆盖了具体 API。发布资格另依赖匹配的完整收据和[发布门禁](../../../docs/maintenance/releases.md)。

交付时分开说明定向结果、真实出包与平台证据、完整验收和仍未知的项。
