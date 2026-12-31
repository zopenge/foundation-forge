---
"@openge/forge-release-vercel": patch
---

在受管检出的 node_modules 中连续观察到普通文件或目录消失时，在原时限内退避并重新完整计量，避免包安装期间的临时目录重命名过早中断发布。保留原容量、取消、身份与链接检查。
