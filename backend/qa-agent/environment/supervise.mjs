// Runs one child program and makes sure it never outlives the BugSnap backend that started it.
//
//   node supervise.mjs <parentPid> <script> [args...]
//
// The child (QA instance backend, "vite preview" or the Playwright runner) is killed together with
// its own children when the parent backend exits for any reason, including being killed by
// "node --watch" or the task manager, which would otherwise leave orphaned servers on the ports.
import { spawn, execFile } from 'node:child_process';

const [parentArg, script, ...args] = process.argv.slice(2);
const parentPid = Number(parentArg);
if (!Number.isInteger(parentPid) || !script) {
  console.error('Usage: node supervise.mjs <parentPid> <script> [args...]');
  process.exit(2);
}

const child = spawn(process.execPath, [script, ...args], {
  stdio: 'inherit',
  env: process.env,
  detached: process.platform !== 'win32',
});

let stopping = false;
function killChildTree() {
  if (stopping || child.exitCode !== null) return;
  stopping = true;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => process.exit(1));
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
    process.exit(1);
  }
}

const parentAlive = () => {
  try {
    process.kill(parentPid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

setInterval(() => {
  if (!parentAlive()) killChildTree();
}, 1000);
process.on('SIGTERM', killChildTree);
process.on('SIGINT', killChildTree);
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
