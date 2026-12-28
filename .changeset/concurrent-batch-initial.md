---
"@openge/forge-concurrent-batch": patch
---

新增固定列表的有限并发执行。首次失败或外部取消后停止分配新任务，通知在途任务并等待全部结束。
