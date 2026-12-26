# 并发控制

| 需求 | 使用 package |
| --- | --- |
| 在同一作用域内按键共享进行中的异步任务，分别等待、取消和释放 | [`@openge/forge-single-flight`](single-flight.md) |

任务完成后的缓存、并发总量限制和任务键的隔离规则由调用方决定。
