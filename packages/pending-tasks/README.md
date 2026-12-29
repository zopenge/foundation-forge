# @openge/forge-pending-tasks

Track promises that have already started and wait for a scope to become idle.
The public ESM entry works in Node.js and browsers without runtime dependencies.

```ts
import { createPendingTasks } from '@openge/forge-pending-tasks';

const tasks = createPendingTasks();
const first = tasks.track(Promise.resolve(3));
const followUp = first.then(value => tasks.track(Promise.resolve(value + 1)));
await tasks.drain();
const value = await followUp;
```

- `track(promise)` returns the original promise. Repeated registration of the same pending promise counts once.
- `size` counts registrations until their settlement handlers run. Both fulfillment and rejection release a registration.
- `drain()` waits until it observes an empty set, including registrations made during earlier rounds. Concurrent drains are independent. Rejections do not interrupt draining. Handle results and failures on the original promises.

Stop accepting new work before draining for shutdown. Each scope can be reused.
Tasks registered after the empty check belong to a later drain. Unfinished work,
continuous additions, or a task waiting for its own scope to drain can keep a
drain pending indefinitely. The caller owns cancellation and timeouts.
