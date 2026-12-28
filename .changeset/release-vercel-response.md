---
"@openge/forge-release-vercel": patch
---

构建信息与显式路由的 API 响应使用有界字节流读取。超限后即使取消或关闭失败，也会保留原始超限诊断并报告清理状态。
