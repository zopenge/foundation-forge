# 等待已启动的任务结束

`@openge/forge-pending-tasks` 的根入口适用于 Node.js 和浏览器，无运行时依赖。每个资源所有者可用 `createPendingTasks()` 创建独立集合。

```ts
import { createPendingTasks } from '@openge/forge-pending-tasks';

const tasks = createPendingTasks();
const first = tasks.track(Promise.resolve(3));
const followUp = first.then(value => tasks.track(Promise.resolve(value + 1)));
await tasks.drain();
const value = await followUp;
```

- `track(promise)` 返回原 Promise，同一 Promise 重复登记只计一次。成功或拒绝都会自动移除。调用方仍须处理任务结果和错误。
- `size` 是当前登记数，结算回调运行后才减小。集合不会保留已结束任务的结果或错误历史。
- `drain()` 在每轮等待后重新检查集合，同时等待的调用都覆盖排空期间登记的任务。任务拒绝不会使等待提前失败。等待完成后仍可继续登记。

资源释放前由所有者先停止接收外部工作，再等待排空。观察到集合为空之后登记的任务不属于本次等待。持续追加、任务永不结束或任务等待包含自己的排空操作都会使等待无法完成。取消和超时由调用方负责。
