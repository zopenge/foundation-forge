import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import process from 'node:process';
import { createManagedExecution } from '../../dist/node/managed-execution.js';
import { openManagedSlot } from '../../dist/node/managed-paths.js';
import { createManagedSession } from '../../dist/node/managed-process.js';
import { Execution } from '../../dist/node/execution.js';
import { ReleaseError } from '../../dist/node/errors.js';
import { isKnownProcessFailureCode } from '../../dist/node/managed-process-diagnostics.js';
import { installReadQueryComponentExecution } from './component-command-runtime.mjs';

const [frozen, phase, stage] = process.argv.slice(2);
if (!frozen || !['before', 'after'].includes(phase) || !['closure', 'later'].includes(stage)) throw new Error('fixture arguments required');
let point = 'input';
try {
  // 父测试读取刚提交的夹具来源，子进程执行真实槽位准入、原子写入和故障边界。
  const source = JSON.parse(frozen), { root: cwd, config } = source;
  point = 'slot';
  installReadQueryComponentExecution(Execution, { fixtureManagementRoot: cwd, managementOnly: true, reuseSourceIdentity: true });
  const slot = await openManagedSlot(source, createManagedExecution(cwd, config, undefined, []));
  point = 'anchor';
  await mkdir(slot.paths.checkoutRoot, { recursive: true });
  await slot.store.writeAnchor({ schemaVersion: 2, slotId: slot.slotId, slotPath: slot.paths.slotRoot, sourceRoot: source.root, configPath: source.configPath });
  point = 'session';
  const session = await createManagedSession(slot, 'publish');
  const write = slot.store.writeState.bind(slot.store);
  const exitAtBoundary = async () => {
    point = 'marker';
    await writeFile(resolve(slot.paths.checkoutRoot, 'crash-boundary'), `${phase}:${stage}`);
    // 自有 argv 已返回精确关闭证据；真实退出协调者，故意不执行终态重绑或锁收尾。
    process.exit(71);
  };
  slot.store.writeState = async (state, beforeCommit, measure) => {
    const selected = !!state.processes.at(-1)?.terminalSha256 && (stage === 'closure' || state.stage === 'install');
    const previous = point;
    point = 'prepare-state';
    await write(state, async prepared => {
      point = 'bind-terminal';
      await beforeCommit?.(prepared);
      if (selected && phase === 'before') await exitAtBoundary();
      point = 'commit-state';
    }, measure);
    if (selected && phase === 'after') await exitAtBoundary();
    point = previous;
  };
  point = 'command';
  await session.execution.run('once-only', { command: 'node', args: ['-e', 'require("node:fs").appendFileSync("executions","x")'] }, 'CHECK_FAILED');
  point = 'install';
  session.state.stage = 'install'; await session.persist();
  point = 'missed-boundary';
  throw new Error('fixture did not reach crash boundary');
} catch (error) {
  const details = error instanceof ReleaseError ? error.details : {};
  const report = { phase, stage, point };
  if (error instanceof ReleaseError || isKnownProcessFailureCode(error?.code)) report.code = error.code;
  if (typeof details.reason === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(details.reason)) report.reason = details.reason;
  for (const key of ['causeCode', 'ioCode']) if (isKnownProcessFailureCode(details[key])) report[key] = details[key];
  for (const key of ['nativeCode', 'exitCode', 'elapsedMs']) if (Number.isSafeInteger(details[key])) report[key] = details[key];
  const file = details.causeFile ?? (typeof error?.path === 'string' ? basename(error.path) : undefined);
  const syscall = details.causeSyscall ?? error?.syscall;
  if (['terminal.json', '.terminal.json.next', 'state.json', '.state.json.next', 'run.lock'].includes(file)) report.file = file;
  if (['open', 'write', 'fsync', 'close', 'rename', 'read', 'unlink', 'lstat', 'statfs'].includes(syscall)) report.syscall = syscall;
  if (['command', 'terminal', 'closed-state'].includes(details.causePhase)) report.causePhase = details.causePhase;
  process.stderr.write(`state-worker: ${JSON.stringify(report)}\n`);
  process.exitCode = 1;
}
