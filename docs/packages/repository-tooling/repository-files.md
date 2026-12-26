# `@openge/forge-repository-files`

面向 Node.js 工具链的确定性、只读 Git 仓库文件发现能力。

## 什么时候使用

适合需要定位仓库根、发现受 Git 管理的文件、筛选当前变更、比较固定版本或判断提交祖先关系的开发工具。

它不会修改 Git，也不会在 Git 不可用时偷偷退化成递归扫描文件系统。

## 安装

```sh
pnpm add -D @openge/forge-repository-files
```

## 可用入口

- `@openge/forge-repository-files`：唯一公开入口；实现使用 Node.js/Git。

## 核心能力

- `findRepositoryRoot`：定位 Git 仓库根。
- `listRepositoryFiles` 列出索引中的文件和未忽略的新文件，结果去重排序。已从磁盘删除但仍在索引的文件由调用方判断。默认将反斜杠转成斜杠。比对文件身份时用 `pathFormat: 'git'` 保留文件名中的反斜杠，遇到无效 UTF-8 会拒绝返回结果。
- `listChangedRepositoryFiles`：列出变更和未跟踪文件，并处理 rename/copy target。
- `diffRepositoryTrees` 比较指定提交与另一提交或已写入的目录树。
- `isRepositoryCommitAncestor` 判断两个指定提交的祖先关系。
- `filterIgnoredRepositoryPaths`：按 Git ignore 规则过滤候选路径。
- `normalizeRepositoryPath`：统一为 repository-relative `/` 路径。

## 快速使用

```ts
import {
  listChangedRepositoryFiles,
  listRepositoryFiles,
} from '@openge/forge-repository-files';

const allFiles = await listRepositoryFiles({ cwd: process.cwd() });
const changedFiles = await listChangedRepositoryFiles({ cwd: process.cwd() });
```

返回路径会做仓库相对化、slash 规范化、去重和确定性排序；changed-file 默认不返回已经删除的路径。

## 比较固定版本

传入本地对象库中的完整十六进制 ID。SHA-1 使用 40 位，SHA-256 使用 64 位。分支名、`HEAD`、短 ID、修订表达式和路径表达式均不可用。调用方负责先取得提交 ID 或通过 `git write-tree` 保存目录树，再声明目标类型。

```ts
import { diffRepositoryTrees, isRepositoryCommitAncestor } from '@openge/forge-repository-files';

declare const cwd: string, baseCommit: string, nextCommit: string, treeId: string;
declare const signal: AbortSignal;

const changes = await diffRepositoryTrees({
  cwd, baseCommit, target: { type: 'commit', id: nextCommit }, signal,
});
const saved = await diffRepositoryTrees({
  cwd, baseCommit, target: { type: 'tree', id: treeId }, maxOutputBytes: 1_048_576, signal,
});
const reachable = await isRepositoryCommitAncestor({
  cwd, ancestorCommit: baseCommit, descendantCommit: nextCommit, signal,
});
```

`diffRepositoryTrees` 直接比较两侧目录树，不要求两个提交存在祖先关系。后续暂存、工作区编辑、未跟踪文件和替换引用不会改变结果。相同目录树返回 `[]`。不同目录树按仓库相对路径排序，保留删除项。比较使用 NUL 分隔记录，不推断重命名或复制。移动文件会分别得到删除和新增记录。

每个 `RepositoryTreeChange` 含 `path`、`status`、`before` 和 `after`。路径保留 UTF-8 文件名中的制表符、换行、空格和反斜杠。`A` 表示新增，`before` 为 `null`。`D` 表示删除，`after` 为 `null`。`M` 包括内容或可执行位变化，`T` 表示文件类型变化。两侧存在的条目均提供完整对象 `id`、模式 `mode` 与对象类型 `type`。

| 模式 | 对象类型 | 含义 |
| --- | --- | --- |
| `100644`、`100755` | `blob` | 普通文件、可执行文件 |
| `120000` | `blob` | 符号链接，比较链接本身 |
| `160000` | `commit` | 子模块引用，不展开子模块 |

`isRepositoryCommitAncestor` 两端都要求提交。相同提交或可达的祖先返回 `true`，完整历史中确认非祖先返回 `false`。浅仓库无法证明非祖先或 Git 对否定结果给出诊断时，查询以 `ANCESTRY_UNKNOWN` 拒绝。调用方决定是否改做全量检查或停止后续操作。

## 对象查询的错误与限制

- 两个查询均使用 `cwd` 所在的本地仓库，默认使用当前目录。对象缺失、类型不符或 ID 无效会以 `INVALID_GIT_OBJECT` 拒绝。Git 不可用或执行失败分别返回 `GIT_UNAVAILABLE` 或 `GIT_COMMAND_FAILED`，不会自动获取远端对象。
- Git 各命令的标准输出和标准错误各有 16 MiB 上限。`maxOutputBytes` 仅调整差异命令的每条输出流上限，允许 1 至 16,777,216 的整数，含边界。参数无效产生 `INVALID_OUTPUT_LIMIT`，实际超出上限产生 `GIT_OUTPUT_LIMIT_EXCEEDED`。
- 非法 UTF-8 路径、截断或异常的差异记录会产生 `INVALID_GIT_OUTPUT`。失败时不会交付部分差异。

## 行为与限制

传入 `AbortSignal` 取消操作后，Promise 在 Git 子进程及其流实际关闭后才以 `OPERATION_ABORTED` 拒绝。调用方应等待该 Promise 终态，再回收本次操作自有的目录或文件；取消通知本身不代表进程已经关闭。

本包不提供 commit、branch、push、index 修改或工作区写操作，也不理解 context、风险等级、代码语义或产品目录含义。

## 与其他 Foundation Forge 包的关系

[`forge-text-integrity`](text-integrity.md) 的 Node 扫描可复用本包；[`forge-repository-context`](repository-context.md) 刻意不依赖文件发现，而是只处理调用方已经提供的数据。
