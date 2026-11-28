// npm run test:flowpilot-contract
//
// Contract check against a REAL FlowPilot (FDETracker, Vani branch) backend, using BugSnap AI's
// real integration code. Nothing in FlowPilot's own folder or databases is touched:
//   - FlowPilot runs from its repo with a TEMPORARY SQLite database created in .test-storage/
//     (schema via FlowPilot's own Alembic migrations), on port 8011;
//   - the accounts below exist only in that temporary database (random passwords, never printed);
//   - BugSnap AI runs on port 5115 with the bugsnap_ai_flowpilot_test database and the fake Gemini.
//
// It sets up the recommended least-privilege configuration, then checks:
//   admin creates a "BugSnap Integration" role (projects:view, work_items:view, work_items:create),
//   creates "BugSnap AI Bot" with that role, makes the bot the owner of project BUGSNAP;
//   BugSnap AI signs in as the bot, passes all checks, creates a BUG with the reviewer's priority
//   and the screenshot, refuses a duplicate, and the bot cannot do more than it needs.
//
// Settings (optional): FLOWPILOT_REPO (FlowPilot backend folder), FLOWPILOT_PYTHON (python.exe
// with FlowPilot's dependencies).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLOWPILOT_BACKEND = process.env.FLOWPILOT_REPO || 'C:/Users/vani.M/Flowpilot/FDETracker-Vani/backend';
const PYTHON = process.env.FLOWPILOT_PYTHON || 'C:/Users/vani.M/Flowpilot/.venv-bugsnap-integration/Scripts/python.exe';
const FP_PORT = 8011;
const BUGSNAP_PORT = 5115;
const GEMINI_PORT = 5196;
const FP = `http://127.0.0.1:${FP_PORT}`;
const BS = `http://localhost:${BUGSNAP_PORT}`;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const randomSecret = () => crypto.randomBytes(18).toString('base64url');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!fs.existsSync(path.join(FLOWPILOT_BACKEND, 'app', 'main.py')) || !fs.existsSync(PYTHON)) {
  console.log(`Skipped: FlowPilot backend (${FLOWPILOT_BACKEND}) or its Python (${PYTHON}) was not found.`);
  console.log('Set FLOWPILOT_REPO and FLOWPILOT_PYTHON to run the contract check.');
  process.exit(0);
}

const workDir = path.join(ROOT, '.test-storage', 'flowpilot-contract', String(Date.now()));
fs.mkdirSync(workDir, { recursive: true });
const dbFile = path.join(workDir, 'flowpilot-contract.db').replace(/\\/g, '/');
const flowPilotEnv = { ...process.env, DATABASE_URL: `sqlite:///${dbFile}`, JWT_SECRET_KEY: randomSecret() + randomSecret() };

const processes = [];
function start(command, args, { cwd, env, name }) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  processes.push(child);
  child.name = name;
  child.output = () => output;
  return child;
}
async function waitFor(url, child) {
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) throw new Error(`${child.name} exited:\n${child.output().slice(-2000)}`);
    await sleep(200);
  }
  throw new Error(`${child.name} did not start`);
}
async function call(base, method, pathName, { token, json } = {}) {
  const response = await fetch(`${base}${pathName}`, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(json && { 'Content-Type': 'application/json' }) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

let failed = false;
try {
  console.log(`FlowPilot backend: ${FLOWPILOT_BACKEND}`);
  console.log(`Temporary FlowPilot database: ${dbFile}\n`);

  // 1. Schema with FlowPilot's own migrations, then the real FlowPilot API.
  const migrate = start(PYTHON, ['-m', 'alembic', 'upgrade', 'head'], { cwd: FLOWPILOT_BACKEND, env: flowPilotEnv, name: 'alembic' });
  await new Promise((resolve) => migrate.on('exit', resolve));
  check('FlowPilot migrations applied to the temporary database', migrate.exitCode === 0, migrate.exitCode === 0 ? '' : migrate.output().slice(-500));
  const flowPilot = start(PYTHON, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(FP_PORT)], {
    cwd: FLOWPILOT_BACKEND,
    env: flowPilotEnv,
    name: 'FlowPilot API',
  });
  await waitFor(`${FP}/api/health`, flowPilot);
  check('Real FlowPilot API started (Vani branch)', true, FP);

  // 2. Administrator (first account) sets up the least-privilege bot account and the project.
  const admin = { name: 'Contract Admin', email: `admin-${crypto.randomUUID().slice(0, 8)}@bugsnap-contract.example.com`, password: randomSecret() };
  const registered = await call(FP, 'POST', '/api/auth/register', { json: admin });
  check('First account becomes Administrator', registered.status === 201 && registered.body.user.role_name === 'Administrator', `HTTP ${registered.status}, role ${registered.body?.user?.role_name}`);
  const adminToken = registered.body.access_token;

  const role = await call(FP, 'POST', '/api/roles', {
    token: adminToken,
    json: {
      name: 'BugSnap Integration',
      description: 'Least privilege for BugSnap AI: create Bug work items in its own project.',
      permissions: [
        { module: 'projects', action: 'view' },
        { module: 'work_items', action: 'view' },
        { module: 'work_items', action: 'create' },
      ],
    },
  });
  check('Custom role "BugSnap Integration" created', role.status === 201, `HTTP ${role.status}`);

  const bot = { name: 'BugSnap AI Bot', email: `bugsnap-bot-${crypto.randomUUID().slice(0, 8)}@bugsnap-contract.example.com`, password: randomSecret() };
  const botUser = await call(FP, 'POST', '/api/users', { token: adminToken, json: { ...bot, role_id: role.body.id } });
  check('Admin creates "BugSnap AI Bot" with that role', botUser.status === 201 && botUser.body.role_name === 'BugSnap Integration', `HTTP ${botUser.status}`);
  check(
    'Bot permissions are exactly projects:view, work_items:view, work_items:create',
    JSON.stringify([...(botUser.body.permissions || [])].sort()) === JSON.stringify(['projects:view', 'work_items:create', 'work_items:view']),
    (botUser.body.permissions || []).join(', ')
  );

  const owner = await call(FP, 'PATCH', '/api/settings/general', { token: adminToken, json: { default_project_owner_id: botUser.body.id } });
  const project = await call(FP, 'POST', '/api/projects', { token: adminToken, json: { name: 'BugSnap AI', key: 'BUGSNAP', description: 'Bugs reported from BugSnap AI' } });
  await call(FP, 'PATCH', '/api/settings/general', { token: adminToken, json: { default_project_owner_id: null } });
  check(
    'Project "BugSnap AI" (BUGSNAP) created by the admin and owned by the bot',
    owner.status === 200 && project.status === 201 && project.body.owner_id === botUser.body.id,
    `HTTP ${project.status}, owner ${project.body?.owner_name}`
  );

  // 3. BugSnap AI with the bot's sign-in (fake Gemini for the AI step).
  const gemini = start(process.execPath, ['tests/mocks/fakeGeminiServer.js'], { cwd: ROOT, env: { ...process.env, FAKE_GEMINI_PORT: String(GEMINI_PORT) }, name: 'fake Gemini' });
  await waitFor(`http://localhost:${GEMINI_PORT}/`, gemini);
  const bugsnap = start(process.execPath, ['server.js'], {
    cwd: path.join(ROOT, 'backend'),
    env: {
      ...process.env,
      PORT: String(BUGSNAP_PORT),
      DB_NAME: 'bugsnap_ai_flowpilot_test',
      UPLOADS_DIR: path.join(workDir, 'uploads'),
      GEMINI_API_KEY: 'fake-test-key',
      GEMINI_MODEL: 'fake-gemini-model',
      GEMINI_BASE_URL: `http://localhost:${GEMINI_PORT}`,
      GEMINI_SEND_SCREENSHOT: 'false',
      FLOWPILOT_API_URL: FP,
      FLOWPILOT_WEB_URL: 'http://localhost:5173',
      FLOWPILOT_EMAIL: bot.email,
      FLOWPILOT_PASSWORD: bot.password,
      FLOWPILOT_PROJECT_KEY: 'BUGSNAP',
    },
    name: 'BugSnap AI backend',
  });
  await waitFor(`${BS}/api/health`, bugsnap);

  const status = (await call(BS, 'GET', '/api/flowpilot/status')).body;
  check('BugSnap AI signs in as the bot and all checks pass', status.status === 'connected', status.status === 'connected' ? '' : JSON.stringify(status.checks || status.error));
  check('No extra permissions reported (least privilege)', Array.isArray(status.extraPermissions) && status.extraPermissions.length === 0, (status.extraPermissions || []).join(', '));
  check('Status response contains no credentials', !JSON.stringify(status).includes(bot.password) && !JSON.stringify(status).includes(bot.email));

  // 4. Capture → AI → review (priority "highest", changed to HIGH by QA) → approve → FlowPilot.
  const png = (await fs.promises.readFile(path.join(ROOT, 'chrome-extension', 'icons', 'icon48.png'))).toString('base64');
  const capture = await call(BS, 'POST', '/api/captures', {
    json: {
      title: 'Contract check: coupon is not applied',
      description: 'The order total does not change after applying SPRING.',
      expectedResult: 'Total -10%',
      actualResult: 'Total unchanged',
      page: { url: 'https://shop.example.com/checkout', title: 'Checkout' },
      capturedAt: new Date().toISOString(),
      screenshot: `data:image/png;base64,${png}`,
      environment: { browserName: 'Google Chrome', browserVersion: '157' },
      jsErrors: { included: true, status: 'collected', droppedCount: 0, items: [{ type: 'error', message: 'TypeError: x is undefined', source: 'https://shop.example.com/app.js', line: 1, column: 2, stack: '', timestamp: new Date().toISOString() }] },
    },
  });
  const id = capture.body.id;
  await call(BS, 'POST', `/api/captures/${id}/analyze`);
  const review = {
    title: 'Coupon is not applied at checkout',
    description: 'After applying SPRING the total is not updated.',
    reproductionSteps: ['Open checkout', 'Apply SPRING', 'Check total'],
    expectedResult: 'Total -10%',
    actualResult: 'Total unchanged',
    severity: 'high',
    priority: 'highest',
    observedEvidence: [{ fact: 'TypeError thrown', source: 'javascript_errors' }],
    possibleCauses: [{ hypothesis: 'Response read too early', confidence: 'medium', basedOn: 'TypeError' }],
  };
  const saved = await call(BS, 'PUT', `/api/captures/${id}/report`, { json: { revision: 0, report: review } });
  const approved = await call(BS, 'POST', `/api/captures/${id}/report/approve`, { json: { confirm: true, revision: saved.body.revision } });
  const draft = (await call(BS, 'GET', `/api/captures/${id}/flowpilot`)).body.draft;
  check('Draft prefilled with the reviewer priority (Highest → CRITICAL)', draft?.priority === 'CRITICAL');

  const body = { confirm: true, revision: approved.body.revision, title: draft.title, description: draft.description, priority: 'HIGH', labels: draft.labels, attachScreenshot: true };
  const created = await call(BS, 'POST', `/api/captures/${id}/flowpilot`, { json: body });
  check('Bug work item created through BugSnap AI', created.status === 201 && created.body.status === 'created', `HTTP ${created.status} ${created.body?.workItem?.key || JSON.stringify(created.body?.error)}`);
  check('Screenshot attached in FlowPilot', created.body?.attachment?.status === 'attached', created.body?.attachment?.note);
  check('Work-item URL stored', created.body?.workItem?.url === `http://localhost:5173/work-items/${created.body?.workItem?.id}`, created.body?.workItem?.url);

  // 5. What FlowPilot really stored (read back as the bot).
  const botToken = (await call(FP, 'POST', '/api/auth/login', { json: { email: bot.email, password: bot.password } })).body.access_token;
  const item = await call(FP, 'GET', `/api/work-items/${created.body.workItem.id}`, { token: botToken });
  check('Stored as type BUG, status TODO, priority HIGH, in BUGSNAP', item.body.type === 'BUG' && item.body.status === 'TODO' && item.body.priority === 'HIGH' && item.body.project_key === 'BUGSNAP', `${item.body.key} ${item.body.type} ${item.body.status} ${item.body.priority}`);
  check('Labels include bugsnap-ai, severity-high and the tracking label', ['bugsnap-ai', 'severity-high', draft.trackingLabel].every((l) => item.body.labels.includes(l)), item.body.labels.join(', '));
  check('Description keeps evidence and AI hypotheses apart, with the capture ID', item.body.description.includes('Observed evidence (from the captured data)') && item.body.description.includes('Possible causes (AI-generated hypotheses, not confirmed)') && item.body.description.includes(id));
  const attachments = await call(FP, 'GET', `/api/work-items/${created.body.workItem.id}/attachments`, { token: botToken });
  check('FlowPilot lists the PNG attachment', attachments.body.length === 1 && attachments.body[0].mime_type === 'image/png', attachments.body[0]?.original_file_name);

  // 6. Duplicates and least privilege.
  const again = await call(BS, 'POST', `/api/captures/${id}/flowpilot`, { json: body });
  check('Second submission refused (no duplicate)', again.status === 409 && again.body.error.code === 'FLOWPILOT_ALREADY_SUBMITTED');
  const count = await call(FP, 'GET', '/api/work-items', { token: botToken });
  check('FlowPilot has exactly one work item', count.body.length === 1);
  const noProjects = await call(FP, 'POST', '/api/projects', { token: botToken, json: { name: 'Not allowed', key: 'NOPE' } });
  check('Bot cannot create projects', noProjects.status === 403, `HTTP ${noProjects.status}`);
  const noEdit = await call(FP, 'PATCH', `/api/work-items/${created.body.workItem.id}`, { token: botToken, json: { title: 'changed' } });
  check('Bot cannot edit work items', noEdit.status === 403, `HTTP ${noEdit.status}`);
  const noUsers = await call(FP, 'GET', '/api/users', { token: botToken });
  check('Bot cannot read user accounts', noUsers.status === 403, `HTTP ${noUsers.status}`);

  // 7. Secrets in logs.
  const log = bugsnap.output();
  check('BugSnap AI log has no FlowPilot password or token', !log.includes(bot.password) && !log.includes(botToken) && !log.includes('Bearer '));
} catch (error) {
  failed = true;
  console.error(`\nContract check stopped: ${error.message}`);
} finally {
  for (const child of processes) if (child.exitCode === null) child.kill();
  await sleep(500);
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

const failures = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failures}/${results.length} checks passed${failed ? ' (stopped early)' : ''}. Temporary FlowPilot database removed.`);
process.exit(failures || failed ? 1 : 0);
