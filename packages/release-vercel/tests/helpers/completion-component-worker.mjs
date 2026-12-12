import process from 'node:process';
import { Execution } from '../../dist/node/execution.js';
import { installReadQueryComponentExecution } from './component-command-runtime.mjs';

// 协调器仍由独立进程真实执行，工作命令与关闭证明沿同一受管路径。
const restore = installReadQueryComponentExecution(Execution, {
  fixtureManagementRoot: process.cwd(), readOnlyCheckoutStatus: true, reuseSourceIdentity: true,
});
try { await import('../../package-consumer/completion-worker.mjs'); }
finally { restore(); }
