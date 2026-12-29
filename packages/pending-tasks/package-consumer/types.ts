import { createPendingTasks, type PendingTasks } from '@openge/forge-pending-tasks';

const tasks: PendingTasks = createPendingTasks();
const count: number = tasks.size;
const result: Promise<{ count: number }> = tasks.track(Promise.resolve({ count }));
const done: Promise<void> = tasks.drain();
void Promise.all([result, done]);
