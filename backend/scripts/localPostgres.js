// Manages a LOCAL PostgreSQL server that runs as a normal program in your user
// folder (no admin rights, no Windows service). Listens on localhost only.
//
//   npm run db:setup    first-time setup: create the cluster, start it, create the
//                       "bugsnap" user and databases, write credentials to backend/.env
//   npm run db:start    start the server
//   npm run db:stop     stop the server
//   npm run db:status   is it running?
//
// Locations (override with environment variables):
//   PG_BIN_DIR   PostgreSQL programs  (default %LOCALAPPDATA%\BugSnapAI\postgres17\pgsql\bin)
//   PG_DATA_DIR  database files       (default %LOCALAPPDATA%\BugSnapAI\pgdata)
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(BACKEND_ROOT, '.env');
const ENV_EXAMPLE = path.join(BACKEND_ROOT, '.env.example');

const BASE = path.join(process.env.LOCALAPPDATA || os.homedir(), 'BugSnapAI');
const BIN = process.env.PG_BIN_DIR || path.join(BASE, 'postgres17', 'pgsql', 'bin');
const DATA = process.env.PG_DATA_DIR || path.join(BASE, 'pgdata');
const LOG_FILE = path.join(BASE, 'postgres.log');
// The superuser is only needed for setup; the app never uses it.
const SUPERUSER_PASSWORD_FILE = path.join(BASE, 'postgres-superuser-password.txt');

// Port: PG_PORT, else DB_PORT from backend/.env, else 5432. Pick another port when a
// different PostgreSQL already uses 5432 (set DB_PORT in backend/.env before db:setup).
const PORT = Number(process.env.PG_PORT || readEnvFile().DB_PORT) || 5432;
const APP_USER = 'bugsnap';
// *_qa_run*: throw-away databases for the AI QA Agent's isolated test instance (emptied before every run).
const DATABASES = [
  'bugsnap_ai', 'bugsnap_ai_test', 'bugsnap_ai_dashboard_test', 'bugsnap_ai_jira_test', 'bugsnap_ai_flowpilot_test',
  'bugsnap_ai_qa_run', 'bugsnap_ai_qa_run_test', 'bugsnap_ai_qa_run_dashboard_test',
  // CI/CD pipeline tests: a backend like a CI runner (empty database, catalog import), its QA instance,
  // and a dashboard backend that imports the runner's results.
  'bugsnap_ai_ci_test', 'bugsnap_ai_qa_run_ci_test', 'bugsnap_ai_ci_dashboard_test',
];

const exe = (name) => path.join(BIN, process.platform === 'win32' ? `${name}.exe` : name);
// Passwords use only [0-9a-f], so they are safe to place inside SQL text.
const randomPassword = () => crypto.randomBytes(24).toString('hex');

function run(program, args, options = {}) {
  return spawnSync(exe(program), args, { encoding: 'utf8', ...options });
}

function assertInstalled() {
  if (!fs.existsSync(exe('pg_ctl'))) {
    throw new Error(`PostgreSQL programs not found in ${BIN}. Set PG_BIN_DIR or install PostgreSQL 17.`);
  }
}

const isInitialized = () => fs.existsSync(path.join(DATA, 'PG_VERSION'));
const isRunning = () => isInitialized() && run('pg_ctl', ['status', '-D', DATA]).status === 0;

function initCluster() {
  fs.mkdirSync(BASE, { recursive: true });
  const superPassword = randomPassword();
  const pwFile = path.join(BASE, `.initdb-${process.pid}.tmp`);
  fs.writeFileSync(pwFile, superPassword, { mode: 0o600 });
  try {
    const result = run('initdb', [
      '-D', DATA,
      '-U', 'postgres',
      `--pwfile=${pwFile}`,
      '--auth=scram-sha-256', // every connection needs a password
      '-E', 'UTF8',
      '--no-locale',
    ]);
    if (result.status !== 0) throw new Error(`initdb failed:\n${result.stderr || result.stdout}`);
  } finally {
    fs.rmSync(pwFile, { force: true });
  }
  fs.writeFileSync(SUPERUSER_PASSWORD_FILE, superPassword, { mode: 0o600 });

  // Only accept connections from this computer.
  fs.appendFileSync(
    path.join(DATA, 'postgresql.conf'),
    `\n# BugSnap AI local settings\nlisten_addresses = 'localhost'\nport = ${PORT}\n`
  );
  console.log(`Created database cluster in ${DATA}`);
}

function start() {
  assertInstalled();
  if (!isInitialized()) throw new Error('No database cluster yet. Run "npm run db:setup" first.');
  if (isRunning()) {
    console.log(`PostgreSQL is already running on localhost:${PORT}.`);
    return;
  }
  // stdio "ignore": the server keeps running after this script exits.
  run('pg_ctl', ['start', '-D', DATA, '-l', LOG_FILE, '-w', '-t', '30'], { stdio: 'ignore' });
  if (!isRunning()) throw new Error(`PostgreSQL did not start. See the log: ${LOG_FILE}`);
  console.log(`PostgreSQL is running on localhost:${PORT}.`);
}

function stop() {
  assertInstalled();
  if (!isRunning()) {
    console.log('PostgreSQL is not running.');
    return;
  }
  const result = run('pg_ctl', ['stop', '-D', DATA, '-m', 'fast', '-w']);
  if (result.status !== 0) throw new Error(`pg_ctl stop failed:\n${result.stderr || result.stdout}`);
  console.log('PostgreSQL stopped.');
}

function status() {
  if (!fs.existsSync(exe('pg_ctl'))) console.log(`Not installed (expected in ${BIN}).`);
  else if (!isInitialized()) console.log('Installed, but not set up. Run "npm run db:setup".');
  else console.log(isRunning() ? `Running on localhost:${PORT} (data: ${DATA})` : 'Stopped. Run "npm run db:start".');
}

function readEnvFile() {
  const values = {};
  if (!fs.existsSync(ENV_FILE)) return values;
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

// Sets keys in backend/.env, keeping every other line as it is.
function updateEnvFile(updates) {
  if (!fs.existsSync(ENV_FILE)) fs.copyFileSync(ENV_EXAMPLE, ENV_FILE);
  let lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
  for (const [key, value] of Object.entries(updates)) {
    const index = lines.findIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line));
    if (index >= 0) lines[index] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  fs.writeFileSync(ENV_FILE, lines.join('\n'));
}

async function createUserAndDatabases() {
  const env = readEnvFile();
  const existing = env.DB_PASSWORD;
  // Keep a password the user already chose; replace the template placeholder.
  const appPassword = existing && /^[0-9a-f]{32,}$/.test(existing) ? existing : randomPassword();

  const client = new pg.Client({
    host: 'localhost',
    port: PORT,
    user: 'postgres',
    password: fs.readFileSync(SUPERUSER_PASSWORD_FILE, 'utf8').trim(),
    database: 'postgres',
  });
  await client.connect();
  try {
    const role = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_USER]);
    const verb = role.rowCount ? 'ALTER' : 'CREATE';
    await client.query(`${verb} ROLE ${APP_USER} LOGIN PASSWORD '${appPassword}'`);
    console.log(`${verb === 'CREATE' ? 'Created' : 'Updated'} database user "${APP_USER}".`);

    for (const database of DATABASES) {
      const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
      if (found.rowCount) {
        console.log(`Database "${database}" already exists.`);
      } else {
        await client.query(`CREATE DATABASE ${database} OWNER ${APP_USER} ENCODING 'UTF8' TEMPLATE template0`);
        console.log(`Created database "${database}".`);
      }
    }
  } finally {
    await client.end();
  }

  updateEnvFile({
    DB_HOST: 'localhost',
    DB_PORT: String(PORT),
    DB_NAME: DATABASES[0],
    DB_USER: APP_USER,
    DB_PASSWORD: appPassword,
  });
  console.log('Saved the connection settings in backend/.env (password not shown).');
}

async function setup() {
  assertInstalled();
  if (!isInitialized()) initCluster();
  else console.log(`Using existing database cluster in ${DATA}`);
  start();
  await createUserAndDatabases();
  console.log('\nDone. Next: npm run db:migrate');
}

const commands = { setup, start, stop, status };
const command = process.argv[2];

if (!commands[command]) {
  console.error(`Usage: node scripts/localPostgres.js <${Object.keys(commands).join('|')}>`);
  process.exit(1);
}

try {
  await commands[command]();
} catch (error) {
  console.error(`[BugSnap AI] ${error.message}`);
  process.exit(1);
}
