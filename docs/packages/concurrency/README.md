# 并发控制

| 需求 | 使用 package |
| --- | --- |
| 对固定列表限制并发数，首次失败或取消后等待收尾 | [`@openge/forge-concurrent-batch`](concurrent-batch.md) |
| 跟踪已启动的任务，等待期间允许继续登记 | [`@openge/forge-pending-tasks`](pending-tasks.md) |
| 在同一作用域内按键共享进行中的异步任务，分别等待、取消和释放 | [`@openge/forge-single-flight`](single-flight.md) |

调用方选择并发上限、任务键的隔离规则以及是否缓存结果。
