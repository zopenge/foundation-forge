# @openge/forge-repository-files

## 0.2.0

### Minor Changes

- 260a22f: 新增固定 Git 提交之间、提交与已写入目录树之间的只读差异查询，保留删除、路径原文和两侧条目元数据。新增独立的提交祖先判断，区分非祖先、历史不完整与命令失败。
  
  `listRepositoryFiles` 可选择 `pathFormat: 'git'` 保留 Git 文件名中的字面反斜杠并严格检查 UTF-8。

## 0.1.1

### Patch Changes

- b544386: Git 查询在取消或启动失败后等待真实 `close` 再返回错误，避免调用方收到拒绝后仍与进程竞争文件清理。stdin 模式同时接收管道错误并保留进程首错；原取消、退出码与输出断言保持。

## 0.1.0

### Patch Changes

- 9d292a3: List tracked and untracked files from initialized nested Git submodules without using an unsupported `git ls-files` option combination.

## 0.1.0-rc.0

Initial release candidate with deterministic read-only Git repository file discovery.
