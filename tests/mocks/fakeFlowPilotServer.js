// A FAKE FlowPilot (FDETracker, Vani branch) API for deterministic tests. No real FlowPilot,
// no real accounts. It copies the behaviour of the real API that BugSnap AI relies on:
//
//   POST /api/auth/login                       { email, password } → { access_token (JWT), user }
//   GET  /api/auth/me                          the account's current role and permissions
//   GET  /api/projects?limit=                  projects visible to the account
//   POST /api/work-items                       create (owner-only project, ACTIVE, enum checks)
//   GET  /api/work-items?project_id=&limit=    newest first, with labels
//   POST /api/work-items/{id}/attachments      multipart "file", PNG/JPEG content checks, 10 MiB
//
// Errors use FlowPilot's format: { detail } or { detail, errors: [{ field, message, type }] }.
// Permissions are checked like FlowPilot's require_module_permission (GET=view, POST=create).
//
// Test controls (tests/flowpilot run one at a time):
//   POST /__reset                 fresh data and tokens
//   POST /__config  {…}           password, permissions, roleName, isActive, projectStatus,
//                                 projectOwner ('bot' | 'other'), projectMissing, tokenTtlSeconds
//   POST /__fail    {…}           { path: regex, method, status, body, headers, times, mode: 'respond' | 'create-then-hang', delayMs }
//   POST /__expire-tokens         every issued token answers 401 from now on
//   GET  /__state                 work items, attachments, login count, requests
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.FAKE_FLOWPILOT_PORT) || 5197;
const BOT_EMAIL = 'bugsnap-bot@flowpilot.example.com';
const BOT_PASSWORD = 'fake-flowpilot-password';
const BOT_ID = '6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const OTHER_ID = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
const PROJECT_ID = '11111111-2222-4333-8444-555555555555';
const MINIMAL_PERMISSIONS = ['dashboard:view', 'projects:view', 'work_items:view', 'work_items:create'];

function freshState() {
  return {
    options: {
      password: BOT_PASSWORD,
      permissions: [...MINIMAL_PERMISSIONS],
      roleName: 'BugSnap Integration',
      isActive: true,
      projectStatus: 'ACTIVE',
      projectOwner: 'bot',
      projectMissing: false,
      tokenTtlSeconds: 1800,
    },
    tokens: new Map(), // token → expiresAt (ms)
    loginCount: 0,
    workItems: [],
    attachments: [],
    failures: [],
    requests: [],
  };
}
let state = freshState();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

const userRead = () => ({
  id: BOT_ID,
  name: 'BugSnap AI Bot',
  email: BOT_EMAIL,
  created_at: '2026-11-19T00:00:00Z',
  role_id: 'role-1',
  role_name: state.options.roleName,
  is_active: state.options.isActive,
  permissions: state.options.permissions,
});

function project() {
  if (state.options.projectMissing) return null;
  const owner = state.options.projectOwner === 'bot' ? { id: BOT_ID, name: 'BugSnap AI Bot' } : { id: OTHER_ID, name: 'Priya Admin' };
  return {
    id: PROJECT_ID,
    key: 'BUGSNAP',
    name: 'BugSnap AI',
    description: 'Bugs reported from BugSnap AI',
    owner_id: owner.id,
    owner_name: owner.name,
    status: state.options.projectStatus,
    start_date: null,
    target_end_date: null,
    created_at: '2026-11-19T00:00:00Z',
    updated_at: '2026-11-19T00:00:00Z',
  };
}

const can = (module, action) => state.options.permissions.includes(`${module}:${action}`) || state.options.permissions.includes(`${module}:manage`);

function authenticate(req) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  const expiresAt = match && state.tokens.get(match[1]);
  return Boolean(expiresAt && expiresAt > Date.now() && state.options.isActive);
}

function validationError(res, errors) {
  send(res, 422, { detail: 'Request validation failed', errors: errors.map(([field, message]) => ({ field, message, type: 'value_error' })) });
}

function workItemRead(item) {
  return { ...item, project_key: 'BUGSNAP', project_name: 'BugSnap AI', assignee_id: null, assignee_name: null, parent_epic_id: null, parent_epic_key: null, parent_work_item_id: null, parent_work_item_key: null, parent_work_item_title: null, story_points: null, start_date: null, due_date: null };
}

function createWorkItem(res, body, { respond = true } = {}) {
  const errors = [];
  const types = ['EPIC', 'STORY', 'TASK', 'BUG', 'SUBTASK'];
  const priorities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 200) errors.push(['body.title', 'String should have at most 200 characters']);
  if (!types.includes(body.type)) errors.push(['body.type', 'Input should be EPIC, STORY, TASK, BUG or SUBTASK']);
  if (!priorities.includes(body.priority)) errors.push(['body.priority', "Input should be 'LOW', 'MEDIUM', 'HIGH' or 'CRITICAL'"]);
  if (body.description != null && (typeof body.description !== 'string' || body.description.length > 10000)) errors.push(['body.description', 'String should have at most 10000 characters']);
  if (!Array.isArray(body.labels) || body.labels.length > 20 || body.labels.some((l) => typeof l !== 'string' || !l.trim() || l.length > 50)) errors.push(['body.labels', 'Invalid labels']);
  if (body.story_points != null && !['STORY', 'TASK'].includes(body.type)) errors.push(['body', 'Story points are only allowed for Stories and Tasks']);
  if (errors.length) return respond ? validationError(res, errors) : null;

  const p = project();
  if (!p || p.id !== body.project_id || (p.owner_id !== BOT_ID && !can('work_items', 'manage'))) return respond ? send(res, 404, { detail: 'Project not found' }) : null;
  if (p.status !== 'ACTIVE') return respond ? send(res, 409, { detail: 'Cannot create work items in an inactive project' }) : null;

  const now = new Date().toISOString();
  const item = {
    id: crypto.randomUUID(),
    key: `BUGSNAP-${state.workItems.length + 1}`,
    title,
    description: body.description ?? null,
    type: body.type,
    status: body.status || 'TODO',
    priority: body.priority,
    labels: body.labels.map((l) => l.trim()),
    project_id: p.id,
    creator_id: BOT_ID,
    created_at: now,
    updated_at: now,
  };
  state.workItems.unshift(item);
  if (respond) send(res, 201, workItemRead(item));
  return item;
}

function parseMultipart(req, raw) {
  const type = req.headers['content-type'] || '';
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(type);
  if (!type.startsWith('multipart/form-data') || !boundary) return null;
  const text = raw.toString('latin1');
  const header = /Content-Disposition: form-data; name="([^"]+)"; filename="([^"]+)"\r\nContent-Type: ([^\r\n]+)\r\n\r\n/i.exec(text);
  if (!header) return null;
  const start = header.index + header[0].length;
  const end = text.indexOf(`\r\n--${boundary[1] || boundary[2]}`, start);
  return { field: header[1], filename: header[2], content: raw.subarray(start, end) };
}

function validImage(filename, content) {
  const ext = filename.toLowerCase().split('.').pop();
  if (ext === 'png') return content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && content.subarray(12, 16).toString('latin1') === 'IHDR';
  if (ext === 'jpg' || ext === 'jpeg') return content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff && content.at(-2) === 0xff && content.at(-1) === 0xd9;
  return null; // unsupported type
}

async function handleApi(req, res, url, raw) {
  const path = url.pathname;
  const method = req.method;
  const json = () => {
    try {
      return JSON.parse(raw.toString('utf8') || '{}');
    } catch {
      return null;
    }
  };

  const failure = state.failures.find((f) => (!f.method || f.method === method) && new RegExp(f.path).test(path));
  if (failure) {
    failure.times -= 1;
    if (failure.times <= 0) state.failures.splice(state.failures.indexOf(failure), 1);
    if (failure.mode === 'create-then-hang' && path === '/api/work-items' && authenticate(req)) {
      createWorkItem(res, json() || {}, { respond: false });
      await sleep(failure.delayMs || 5000);
      return send(res, 504, { detail: 'Gateway timeout' });
    }
    if (failure.delayMs) await sleep(failure.delayMs);
    return send(res, failure.status || 503, failure.body ?? { detail: 'Injected failure' }, failure.headers || {});
  }

  if (method === 'GET' && path === '/api/health') return send(res, 200, { status: 'ok' });

  if (method === 'POST' && path === '/api/auth/login') {
    state.loginCount += 1;
    const body = json() || {};
    // Like the real FlowPilot (email-validator): reserved domains are not valid email addresses.
    if (/\.(test|local|localhost|invalid|example)$/i.test(String(body.email))) {
      return send(res, 422, { detail: 'Request validation failed', errors: [{ field: 'body.email', message: 'value is not a valid email address', type: 'value_error' }] });
    }
    if (String(body.email).toLowerCase() !== BOT_EMAIL || body.password !== state.options.password || !state.options.isActive) {
      return send(res, 401, { detail: 'Invalid email or password' });
    }
    const exp = Math.floor(Date.now() / 1000) + state.options.tokenTtlSeconds;
    const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: BOT_ID, jti: crypto.randomUUID(), exp })}.fake-signature-${crypto.randomBytes(6).toString('hex')}`;
    state.tokens.set(token, exp * 1000);
    return send(res, 200, { access_token: token, token_type: 'bearer', user: userRead() });
  }

  if (!authenticate(req)) return send(res, 401, { detail: 'Authentication required' }, { 'WWW-Authenticate': 'Bearer' });

  if (method === 'GET' && path === '/api/auth/me') return send(res, 200, userRead());

  const need = (module) => {
    const action = method === 'GET' ? 'view' : 'create';
    if (!can(module, action)) {
      send(res, 403, { detail: `Permission required: ${module}:${action}` });
      return false;
    }
    return true;
  };

  if (method === 'GET' && path === '/api/projects') {
    if (!need('projects')) return undefined;
    const p = project();
    return send(res, 200, p ? [p] : []);
  }

  if (path === '/api/work-items' && method === 'POST') {
    if (!need('work_items')) return undefined;
    const body = json();
    if (!body) return send(res, 422, { detail: 'Request validation failed', errors: [] });
    return createWorkItem(res, body);
  }

  if (path === '/api/work-items' && method === 'GET') {
    if (!need('work_items')) return undefined;
    const projectId = url.searchParams.get('project_id');
    const limit = Number(url.searchParams.get('limit')) || 50;
    return send(res, 200, state.workItems.filter((i) => !projectId || i.project_id === projectId).slice(0, limit).map(workItemRead));
  }

  let m;
  if (method === 'POST' && (m = /^\/api\/work-items\/([^/]+)\/attachments$/.exec(path))) {
    if (!need('work_items')) return undefined;
    const item = state.workItems.find((i) => i.id === m[1]);
    if (!item) return send(res, 404, { detail: 'Work item not found' });
    const file = parseMultipart(req, raw);
    if (!file || file.field !== 'file') return validationError(res, [['body.file', 'Field required']]);
    if (file.content.length > 10 * 1024 * 1024) return send(res, 413, { detail: 'Each attachment must be 10 MB or smaller' });
    const valid = validImage(file.filename, file.content);
    if (valid === null) return send(res, 415, { detail: 'This file type is not supported' });
    if (!valid) return send(res, 415, { detail: 'The uploaded file content does not match its supported file type' });
    const attachment = { id: crypto.randomUUID(), work_item_id: item.id, original_file_name: file.filename, file_size: file.content.length, first_bytes: file.content.subarray(0, 8).toString('hex') };
    state.attachments.push(attachment);
    return send(res, 201, attachment);
  }

  return send(res, 404, { detail: `Fake FlowPilot has no route ${method} ${path}` });
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const parse = () => {
      try {
        return JSON.parse(raw.toString('utf8') || '{}');
      } catch {
        return {};
      }
    };
    try {
      if (url.pathname.startsWith('/__')) {
        if (req.method === 'POST' && url.pathname === '/__reset') {
          state = freshState();
          return send(res, 200, { ok: true });
        }
        if (req.method === 'POST' && url.pathname === '/__config') {
          Object.assign(state.options, parse());
          return send(res, 200, state.options);
        }
        if (req.method === 'POST' && url.pathname === '/__fail') {
          state.failures.push({ times: 1, mode: 'respond', ...parse() });
          return send(res, 200, { ok: true });
        }
        if (req.method === 'POST' && url.pathname === '/__expire-tokens') {
          state.tokens.clear();
          return send(res, 200, { ok: true });
        }
        if (req.method === 'GET' && url.pathname === '/__state') {
          return send(res, 200, {
            workItems: state.workItems,
            attachments: state.attachments,
            loginCount: state.loginCount,
            validTokens: [...state.tokens.keys()],
            requests: state.requests,
          });
        }
        return send(res, 404, {});
      }
      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, { fakeFlowPilot: true });
      state.requests.unshift({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        hasBearer: /^Bearer /.test(req.headers.authorization || ''),
        body: url.pathname.endsWith('/attachments') ? `[multipart ${raw.length} bytes]` : raw.toString('utf8').slice(0, 20_000),
      });
      state.requests.length = Math.min(state.requests.length, 300);
      return await handleApi(req, res, url, raw);
    } catch (error) {
      send(res, 500, { detail: `Fake FlowPilot error: ${error.message}` });
    }
  });
});

server.listen(PORT, () => console.log(`[fake-flowpilot] listening on http://localhost:${PORT}`));
