---
"@openge/forge-repository-files": minor
---

新增固定 Git 提交之间、提交与已写入目录树之间的只读差异查询，保留删除、路径原文和两侧条目元数据。新增独立的提交祖先判断，区分非祖先、历史不完整与命令失败。

`listRepositoryFiles` 可选择 `pathFormat: 'git'` 保留 Git 文件名中的字面反斜杠并严格检查 UTF-8。
