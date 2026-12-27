# @openge/forge-repository-context

## 2.0.6

### Patch Changes

- @openge/forge-source-snapshot@0.3.6

## 2.0.5

### Patch Changes

- @openge/forge-source-snapshot@0.3.5

## 2.0.4

### Patch Changes

- Updated dependencies [b8eb5cf]
  - @openge/forge-generated-artifacts@0.3.0
  - @openge/forge-source-snapshot@0.3.4

## 2.0.3

### Patch Changes

- @openge/forge-source-snapshot@0.3.3
  - @openge/forge-generated-artifacts@0.2.1

## 2.0.2

### Patch Changes

- Updated dependencies [ccd1f46]
  - @openge/forge-source-snapshot@0.3.2

## 2.0.1

### Patch Changes

- Updated dependencies [5ea4f7f]
  - @openge/forge-generated-artifacts@0.2.0
  - @openge/forge-source-snapshot@0.3.1

## 2.0.0

### Major Changes

- 7572183: 调查 SDK 统一返回必有的 `evidenceUnits`，删除 `evidenceBudget` 请求开关。调用方直接使用 `selectEvidence` 和自己的完整输出计量器按预算选择证据；禁用正文读取或无证据时返回空数组。
  
  删除证据规划游标失败后接纳另一展示策略游标的逻辑。调查按当前结果和预算固定使用完整规划或有界正文裁剪，续页仅接受对应策略；旧版 v4 evidence policy 游标明确返回 `CURSOR_MISMATCH`，须重新获取第一页。保留巨大单行、UTF-8、范围覆盖与完整输出字节预算约束。

### Patch Changes

- 329d6bb: 将发布恢复锚点、workspace 收据与需要保留的预构建输入移至持久目录 `state/forge-vercel-release/`，与 `tmp/` 临时过程材料分离。升级前须通过原工具版本在原宿主完成或退役活动运行；不自动查找、复制或降级复用旧目录中的恢复状态，移动路径和文件身份不能保持原恢复证明。
  
  仓库上下文发现默认忽略新的 `tmp/` 临时目录，避免将生成过程材料重新收集为源码。
- Updated dependencies [7572183]
  - @openge/forge-source-snapshot@0.3.0

## 1.1.2

### Patch Changes

- 605a9ca: 修复本地 generation 快照无界累积：成功构建只保留当前快照，持锁回收历史与中断暂存，失败或取消时保护已提交索引。补齐精确引用淘汰诊断、并发读取重试、路径和链接边界，并验证真实 tarball 的反复构建生命周期。

## 1.1.1

### Patch Changes

- @openge/forge-source-snapshot@0.2.2

## 1.1.0

### Minor Changes

- ae120cd: Add compact paginated CLI responses, batch source reads, semantic-input freshness verification, deterministic lexical/BM25 evidence retrieval, and verified Source Snapshot frozen reads.
  
  Add verified semantic evidence upgrades and exact byte-budget selection for CLI investigation responses, with explicit delivered ranges, expansion targets, and separate entry-pagination and body-truncation flags.
  
  Bind evidence continuation to a stable display sequence, preserve explicit path scopes, and recognize decoded Windows query paths without broadening the requested search boundary.
  
  Apply the effective request scope before body reads, preserve explicitly named symbols during hybrid retrieval, and reject evidence selections whose fixed response cost exceeds the public byte budget.
  
  Balance candidates across explicitly named directories in multi-component queries so one component cannot consume every candidate slot.
  
  Repository-context generation indexes now use schema v2; schema v1 local caches must be rebuilt instead of being treated as current.
  
  当调查证据或批量读取的完整响应已满足总字节预算时，保留全部正文，避免平均分配文本额度造成不必要的裁剪。
  
  修正恢复片段的 SourceRef 行范围，使调查首查与续页的完整范围声明对应真实源码切片，避免将十行片段误标为整文件。

## 1.0.3

### Patch Changes

- 6f53be3: 发布经过两个独立仓库完整迁移验证的稳定补丁版本；公共 API 与索引格式保持不变。

## 1.0.2

### Patch Changes

- eb13d37: 大型 TypeScript 仓库构建索引时改为迭代追加抽取结果，避免超过 JavaScript 函数参数上限；宽 scope 同时跳过 `dist` 与 `coverage` 等常规派生输出。

## 1.0.1

### Patch Changes

- 868f550: 修复 Windows 下通过包管理器符号链接调用 CLI 时入口未执行的问题。

## 1.0.0

### Major Changes

- b92fafa: 用经过正式验证的仓库调查、语言适配和可验证 generation API 替换旧的上下文选择与输出比较表面。

### Patch Changes

- Updated dependencies [665bd93]
  - @openge/forge-generated-artifacts@0.1.1

## 0.1.0

### Minor Changes

- 2b1a98a: 新增领域中立的 Repository Context 基础能力，并提供真实 tarball 消费验证。

### Patch Changes

- f07a7de: 新增显式生成物生命周期、有界异步命令执行和确定性配置归档包。Node 能力独立导出，文件系统策略与进程 Provider 由调用者明确选择。配置导入验证摘要并报告尽力回滚结果，旧格式不静默导入。Repository Context 委托通用比较能力，同时保留现有公开行为。
  
  Path Safety 拒绝孤立 UTF-16 代理码元，防止文件系统编码将不同路径合并。Generated Artifacts 在 I/O 前拒绝计划内的文件与祖先冲突，并以实际 UTF-8 字节语义进行换行比较。
  
  Archive ZIP 保留文件名前导 BOM，并复用已校验的路径和偏移解码数据，保持文件名身份与资源上限。
  
  Archive Safety 与 Archive ZIP 精确依赖包含路径修复的后续 RC，保证独立安装也获得相同校验规则。
- Updated dependencies [f07a7de]
  - @openge/forge-generated-artifacts@0.1.0

## 0.1.0-rc.1

- 通过 Trusted Publishing 发布新 RC，并精确依赖 Generated Artifacts 的后续 RC。
- 通用输出比较委托 Generated Artifacts Core，保留任意字符串输出键、CRLF/CR/LF 比较、missing/stale/unexpected 以及原始字符串区别。

## 0.1.0-rc.0

### Minor Changes

- 新增领域中立的 registry 校验、稳定去重、选择、闭包、预算诊断和确定性输出比较。
