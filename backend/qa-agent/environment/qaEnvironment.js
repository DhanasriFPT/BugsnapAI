// The isolated QA instance: a second copy of BugSnap that generated tests run against.
//
//   backend   node server.js on QA_AGENT_ENV_BACKEND_PORT, database QA_AGENT_ENV_DB
//   frontend  a fresh production build of the dashboard served by "vite preview" on QA_AGENT_ENV_FRONTEND_PORT
//
// Safety:
// - The database name must contain "_qa_run" and differ from this backend's database, so a run can
//   never empty or change your real data. It is emptied before every run (reset()).
// - The instance has no AI key, no Jira and no FlowPilot credentials: tests cannot cost money or reach
//   external systems. It cannot start QA instances of its own.
// - Only one instance exists; it stops after QA_AGENT_ENV_IDLE_STOP_MS without use and when this
//   backend stops (supervise.mjs).
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import pg from 'pg';
import config from '../../config/env.js';
import { createLog, killTree, minimalEnv, runToCompletion, startSupervised } from './processes.js';

const BACKEND_ROOT = path.resolve(config.qaAgent.repoDir, 'backend');
const FRONTEND_ROOT = path.resolve(config.qaAgent.repoDir, 'frontend');
const VITE = path.join(FRONTEND_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

const settings = config.qaAgent.environment;
const backendUrl = `http://localhost:${settings.backendPort}`;
const frontendUrl = `http://localhost:${settings.frontendPort}`;

export class EnvironmentError extends Error {
  constructor(message, log = '') {
    super(message);
    this.name = 'EnvironmentError';
    this.log = log;
  }
}

/** Why the configured QA instance may not be used, or null when it is safe. */
export function environmentProblem() {
  if (config.qaAgent.executionDisabled) return 'Test execution is disabled in this backend (it is itself a QA instance).';
  if (!/_qa_run/.test(settings.database)) return `QA_AGENT_ENV_DB "${settings.database}" must contain "_qa_run": it is emptied before every run.`;
  if (settings.database === config.db.database) return 'QA_AGENT_ENV_DB must not be the database this backend uses.';
  if (settings.backendPort === config.port || settings.frontendPort === config.port || settings.backendPort === settings.frontendPort) {
    return 'QA_AGENT_ENV_BACKEND_PORT and QA_AGENT_ENV_FRONTEND_PORT must be two free ports, different from PORT.';
  }
  return null;
}

const state = {
  status: 'stopped', // stopped | starting | running | stopping | failed
  error: '',
  startedAt: null,
  lastUsedAt: null,
  backend: null,
  frontend: null,
  log: createLog(),
  starting: null, // promise while starting
  idleTimer: null,
};

export function describeEnvironment() {
  return {
    status: state.status,
    error: state.error,
    problem: environmentProblem(),
    backendUrl,
    frontendUrl,
    database: settings.database,
    startedAt: state.startedAt,
    lastUsedAt: state.lastUsedAt,
    idleStopMinutes: Math.round(settings.idleStopMs / 60_000),
  };
}

export function environmentLog() {
  return state.log.text();
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1' }, () => server.close(() => resolve(true)));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, label, deadline, child) {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new EnvironmentError(`The QA instance ${label} stopped while starting.`, state.log.text());
    try {
      if (await check()) return;
    } catch {
      /* not ready yet */
    }
    await sleep(500);
  }
  throw new EnvironmentError(`The QA instance ${label} did not start in time.`, state.log.text());
}

function qaDbEnv() {
  return {
    DB_HOST: config.db.host,
    DB_PORT: String(config.db.port),
    DB_USER: config.db.user,
    DB_PASSWORD: config.db.password,
    DB_SSL: String(config.db.ssl),
    DB_NAME: settings.database,
  };
}

// Everything the QA backend needs; external services are switched off explicitly, because the
// QA backend would otherwise read them from backend/.env.
function qaBackendEnv() {
  return minimalEnv({
    ...qaDbEnv(),
    PORT: String(settings.backendPort),
    NODE_ENV: 'development',
    UPLOADS_DIR: path.join(config.qaAgent.workDir, 'qa-instance', 'uploads'),
    CORS_ORIGINS: frontendUrl,
    FRONTEND_URL: frontendUrl,
    GEMINI_API_KEY: '',
    JIRA_CLIENT_ID: '',
    JIRA_CLIENT_SECRET: '',
    JIRA_TOKEN_ENCRYPTION_KEY: '',
    JIRA_SITE_URL: '',
    FLOWPILOT_EMAIL: '',
    FLOWPILOT_PASSWORD: '',
    FLOWPILOT_API_URL: 'http://localhost:9',
    QA_AGENT_EXECUTION_DISABLED: 'true',
  });
}

async function start() {
  const problem = environmentProblem();
  if (problem) throw new EnvironmentError(problem);
  state.log = createLog();

  for (const port of [settings.backendPort, settings.frontendPort]) {
    if (!(await portFree(port))) {
      throw new EnvironmentError(`Port ${port} is already in use. Stop the program using it or change the QA_AGENT_ENV_*_PORT settings.`);
    }
  }
  const deadline = Date.now() + settings.startTimeoutMs;
  const remaining = () => Math.max(deadline - Date.now(), 1000);

  // 1. Bring the QA database up to date.
  const migrate = await runToCompletion({
    script: path.join(BACKEND_ROOT, 'scripts', 'migrate.js'),
    cwd: BACKEND_ROOT,
    env: minimalEnv(qaDbEnv()),
    timeoutMs: remaining(),
  });
  state.log.append(migrate.log);
  if (migrate.code !== 0) {
    throw new EnvironmentError(
      `Could not prepare the QA database "${settings.database}". If it does not exist, run "npm run db:setup" in backend.`,
      migrate.log
    );
  }

  // 2. Build the dashboard against the QA backend (the current code, every time).
  const buildDir = path.join(config.qaAgent.workDir, 'qa-instance', 'frontend');
  const build = await runToCompletion({
    script: VITE,
    args: ['build', '--outDir', buildDir, '--emptyOutDir', '--logLevel', 'warn'],
    cwd: FRONTEND_ROOT,
    env: minimalEnv({ VITE_API_BASE_URL: backendUrl, NODE_ENV: 'production' }),
    timeoutMs: remaining(),
  });
  state.log.append(build.log);
  if (build.code !== 0) throw new EnvironmentError('Could not build the dashboard for the QA instance.', build.log);

  // 3. Start the backend and the frontend.
  state.backend = startSupervised({ script: path.join(BACKEND_ROOT, 'server.js'), cwd: BACKEND_ROOT, env: qaBackendEnv(), log: state.log });
  state.frontend = startSupervised({
    script: VITE,
    args: ['preview', '--port', String(settings.frontendPort), '--strictPort', '--outDir', buildDir],
    cwd: FRONTEND_ROOT,
    env: minimalEnv(),
    log: state.log,
  });
  for (const child of [state.backend, state.frontend]) {
    child.on('exit', () => {
      if (state.status === 'running') {
        state.status = 'failed';
        state.error = 'A QA instance program stopped unexpectedly.';
        stopProcesses();
      }
    });
  }

  await waitFor(
    async () => {
      const response = await fetch(`${backendUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      const body = await response.json();
      return body.database?.status === 'connected';
    },
    'backend',
    deadline,
    state.backend
  );
  await waitFor(async () => (await fetch(frontendUrl, { signal: AbortSignal.timeout(2000) })).ok, 'frontend', deadline, state.frontend);
}

async function stopProcesses() {
  const children = [state.backend, state.frontend];
  state.backend = null;
  state.frontend = null;
  await Promise.all(children.map((child) => killTree(child)));
}

function scheduleIdleStop() {
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (!inUse) stopEnvironment().catch(() => {});
    else scheduleIdleStop();
  }, settings.idleStopMs);
  state.idleTimer.unref();
}

let inUse = 0;

/** Starts the QA instance if needed. Concurrent callers share one start. */
export async function ensureEnvironment() {
  if (state.status === 'running') {
    state.lastUsedAt = new Date().toISOString();
    scheduleIdleStop();
    return describeEnvironment();
  }
  if (!state.starting) {
    state.status = 'starting';
    state.error = '';
    state.starting = start()
      .then(() => {
        state.status = 'running';
        state.startedAt = new Date().toISOString();
        state.lastUsedAt = state.startedAt;
        scheduleIdleStop();
      })
      .catch(async (error) => {
        await stopProcesses();
        state.status = 'failed';
        state.error = error.message;
        throw error;
      })
      .finally(() => {
        state.starting = null;
      });
  }
  await state.starting;
  return describeEnvironment();
}

/** Marks the instance as busy (a run or an inspection) so the idle timer does not stop it. */
export async function useEnvironment(work) {
  inUse += 1;
  try {
    await ensureEnvironment();
    return await work(describeEnvironment());
  } finally {
    inUse -= 1;
    state.lastUsedAt = new Date().toISOString();
    scheduleIdleStop();
  }
}

export async function stopEnvironment() {
  if (state.starting) await state.starting.catch(() => {});
  if (state.status === 'stopped') return describeEnvironment();
  state.status = 'stopping';
  clearTimeout(state.idleTimer);
  await stopProcesses();
  state.status = 'stopped';
  state.startedAt = null;
  return describeEnvironment();
}

export function environmentBusy() {
  return inUse > 0;
}

/**
 * Empties every table of the QA database (except the migration history) and its uploads.
 * Refuses unless the database is the configured QA database (see environmentProblem()).
 */
export async function resetEnvironmentData() {
  const problem = environmentProblem();
  if (problem) throw new EnvironmentError(problem);
  const client = new pg.Client({ ...qaClientConfig(), database: settings.database });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY tablename"
    );
    if (rows.length) {
      const tables = rows.map((row) => `"${row.tablename.replace(/"/g, '""')}"`).join(', ');
      await client.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
    }
  } finally {
    await client.end();
  }
  await fs.rm(path.join(config.qaAgent.workDir, 'qa-instance', 'uploads'), { recursive: true, force: true });
}

function qaClientConfig() {
  return {
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    ssl: config.db.ssl ? { rejectUnauthorized: true } : false,
    connectionTimeoutMillis: config.db.connectionTimeoutMs,
  };
}
