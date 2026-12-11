// Starting and stopping the AI QA Agent's helper programs safely.
//
// - Programs are started with node directly (never through a shell) with fixed arguments.
// - Their environment is minimal: system paths plus the values passed in. API keys, Jira and
//   FlowPilot credentials of this backend are NOT passed on.
// - Long-running programs run under supervise.mjs, so they stop when this backend stops.
import { spawn, execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactText } from '../../ai/redact.js';

const SUPERVISOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'supervise.mjs');

// System variables programs need to run (find node, temp folders, the Playwright browsers).
const PASS_THROUGH = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME',
  'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData', 'ProgramFiles', 'ComSpec', 'PLAYWRIGHT_BROWSERS_PATH', 'LANG',
];

/** @param {Record<string, string>} extra */
export function minimalEnv(extra = {}) {
  const env = {};
  for (const key of PASS_THROUGH) if (process.env[key] !== undefined) env[key] = process.env[key];
  return { ...env, ...extra };
}

/** Keeps the last `max` characters of a program's output, redacted. */
export function createLog(max = 20_000) {
  let text = '';
  return {
    append(chunk) {
      text = (text + chunk.toString()).slice(-max);
    },
    text: () => redactText(text.replace(/\x1b\[[0-9;]*m/g, '')).text,
  };
}

/**
 * Starts a supervised node program. Returns the child process (the supervisor).
 * @param {{ script: string, args?: string[], cwd: string, env: object, log?: object }} options
 */
export function startSupervised({ script, args = [], cwd, env, log }) {
  const child = spawn(process.execPath, [SUPERVISOR, String(process.pid), script, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => log?.append(chunk));
  child.stderr.on('data', (chunk) => log?.append(chunk));
  return child;
}

/** Kills a program and every program it started. */
export function killTree(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
    } else {
      child.kill('SIGTERM');
    }
    setTimeout(resolve, 5000).unref();
  });
}

/**
 * Runs a supervised node program to completion with a time limit.
 * @returns {Promise<{ code: number|null, timedOut: boolean, log: string }>}
 */
export function runToCompletion({ script, args = [], cwd, env, timeoutMs, onStart, logMax }) {
  const log = createLog(logMax);
  return new Promise((resolve) => {
    const child = startSupervised({ script, args, cwd, env, log });
    onStart?.(child);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (error) => log.append(`\n${error.message}`));
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, log: log.text() });
    });
  });
}
