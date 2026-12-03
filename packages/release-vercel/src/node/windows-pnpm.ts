import { spawn } from 'node:child_process';

// Give pnpm a hidden console that lifecycle shells inherit inside the same owned Job.
const child = spawn(process.execPath, process.argv.slice(2), {
  windowsHide: true,
  shell: false,
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.pipe(process.stdout, { end: false });
child.stderr.pipe(process.stderr, { end: false });
child.once('error', () => { process.exitCode = 1; });
child.once('close', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code !== null && code >= 0 ? code : 1;
});
