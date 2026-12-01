---
"@openge/forge-release-vercel": patch
---

减少冻结 checkout 核验中重复的磁盘预算扫描。固定的只读 Git 命令共享批次级预算监控，每条命令仍须分别核验授权、进程身份和关闭证明。
