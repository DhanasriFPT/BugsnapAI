// A FAKE Atlassian (OAuth 2.0 3LO) + Jira Cloud REST API v3 for deterministic tests.
// No real Jira account, no network, no cost.
//
// The backend talks to it through JIRA_AUTH_BASE_URL / JIRA_API_BASE_URL, exactly as it
// would talk to auth.atlassian.com and api.atlassian.com, so the real OAuth code, token
// encryption, refresh, error handling and field mapping are all exercised.
//
//   GET  /authorize                         consent page: redirects straight back with ?code (or ?error)
//   POST /oauth/token                       authorization_code + rotating refresh_token grants
//   GET  /oauth/token/accessible-resources  the Jira site of the token
//   /ex/jira/<cloudId>/rest/api/3/…         myself, project/search, createmeta, mypermissions,
//                                           attachment/meta, issue (create), issue/{key}/attachments,
//                                           search/jql
//
// Test controls (tests/jira only; they run one at a time):
//   POST /__reset                  forget everything (tokens, issues, settings, failures)
//   POST /__config  {…}            consent: 'approve'|'deny', expiresIn, noRefreshToken,
//                                  attachmentsEnabled, createProjectsVisible (false = no projects)
//   POST /__fail    {…}            inject a failure: { path: regex, method, status, body, headers,
//                                  times (default 1), mode: 'respond' | 'create-then-hang', delayMs }
//   POST /__expire-access-tokens   every access token now answers 401 (refresh still works)
//   POST /__revoke                 every access AND refresh token is invalid (user revoked the app)
//   GET  /__state                  issues created, tokens issued, requests received
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.FAKE_JIRA_PORT) || 5198;
const FAKE_CLIENT_ID = 'fake-jira-client-id';
const FAKE_CLIENT_SECRET = 'fake-jira-client-secret';
const FAKE_CLOUD_ID = '3f9a2c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b';
const FAKE_SITE_URL = 'https://bugsnap-test.atlassian.net';

const PRIORITIES = [
  { id: '1', name: 'Highest' },
  { id: '2', name: 'High' },
  { id: '3', name: 'Medium' },
  { id: '4', name: 'Low' },
  { id: '5', name: 'Lowest' },
];
const CUSTOM_PRIORITIES = [
  { id: '10', name: 'P1' },
  { id: '11', name: 'P2' },
  { id: '12', name: 'P3' },
];

const sys = (fieldId, name, type, { required = false, hasDefaultValue = false, allowedValues, items } = {}) => ({
  fieldId,
  key: fieldId,
  name,
  required,
  hasDefaultValue,
  schema: { type, system: fieldId, ...(items && { items }) },
  operations: ['set'],
  ...(allowedValues && { allowedValues }),
});
const custom = (fieldId, name, type, customType, { required = false, allowedValues } = {}) => ({
  fieldId,
  key: fieldId,
  name,
  required,
  hasDefaultValue: false,
  schema: { type, custom: `com.atlassian.jira.plugin.system.customfieldtypes:${customType}`, customId: Number(fieldId.split('_')[1]) },
  operations: ['set'],
  ...(allowedValues && { allowedValues }),
});

const baseFields = () => [
  sys('summary', 'Summary', 'string', { required: true }),
  sys('issuetype', 'Issue Type', 'issuetype', { required: true }),
  sys('project', 'Project', 'project', { required: true }),
  sys('reporter', 'Reporter', 'user', { required: true, hasDefaultValue: true }),
  sys('description', 'Description', 'string'),
  sys('labels', 'Labels', 'array', { items: 'string' }),
  sys('attachment', 'Attachment', 'array', { items: 'attachment' }),
];

// Different projects have different issue types, fields and priorities on purpose.
const PROJECTS = {
  QA: {
    id: '10000',
    name: 'QA Project',
    permissions: { CREATE_ISSUES: true, CREATE_ATTACHMENTS: true },
    issueTypes: {
      10001: { name: 'Bug', fields: [...baseFields(), sys('priority', 'Priority', 'priority', { allowedValues: PRIORITIES }), custom('customfield_10050', 'BugSnap capture ID', 'string', 'textfield')] },
      10002: { name: 'Task', fields: baseFields() },
      10003: { name: 'Sub-task', subtask: true, fields: baseFields() },
    },
  },
  CUST: {
    id: '10100',
    name: 'Custom Fields Project',
    permissions: { CREATE_ISSUES: true, CREATE_ATTACHMENTS: true },
    issueTypes: {
      10001: {
        name: 'Bug',
        fields: [
          ...baseFields(),
          sys('priority', 'Priority', 'priority', { required: true, allowedValues: CUSTOM_PRIORITIES }),
          custom('customfield_10100', 'Team', 'option', 'select', { required: true, allowedValues: [{ id: '20001', value: 'Web' }, { id: '20002', value: 'Mobile' }] }),
          custom('customfield_10101', 'Story points', 'number', 'float', { required: true }),
        ],
      },
      10004: {
        name: 'Incident',
        fields: [...baseFields(), custom('customfield_10200', 'Affected services', 'array', 'cascadingselect', { required: true })],
      },
    },
  },
  NOATTACH: {
    id: '10300',
    name: 'No Attachments Project',
    permissions: { CREATE_ISSUES: true, CREATE_ATTACHMENTS: false },
    issueTypes: { 10001: { name: 'Bug', fields: [...baseFields(), sys('priority', 'Priority', 'priority', { allowedValues: PRIORITIES })] } },
  },
  // The account can see it but not create issues in it (not returned by project/search?action=create).
  READONLY: {
    id: '10200',
    name: 'Read Only Project',
    permissions: { CREATE_ISSUES: false, CREATE_ATTACHMENTS: false },
    issueTypes: { 10001: { name: 'Bug', fields: [...baseFields(), sys('priority', 'Priority', 'priority', { allowedValues: PRIORITIES })] } },
  },
};

function freshState() {
  return {
    codes: new Map(), // code → { redirectUri, used }
    accessTokens: new Map(), // token → expiresAt (ms)
    refreshTokens: new Set(),
    tokensIssued: 0,
    refreshes: 0,
    issues: [],
    nextIssueId: 10001,
    issueCounters: {},
    failures: [],
    requests: [],
    options: { consent: 'approve', expiresIn: 3600, noRefreshToken: false, attachmentsEnabled: true, createProjectsVisible: true },
  };
}

let state = freshState();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
const jiraError = (res, status, messages = [], errors = {}) => send(res, status, { errorMessages: messages, errors });

function issueTokens() {
  state.tokensIssued += 1;
  const n = state.tokensIssued;
  const accessToken = `fake-access-${n}-${crypto.randomBytes(8).toString('hex')}`;
  const refreshToken = `fake-refresh-${n}-${crypto.randomBytes(8).toString('hex')}`;
  state.accessTokens.set(accessToken, Date.now() + state.options.expiresIn * 1000);
  if (!state.options.noRefreshToken) state.refreshTokens.add(refreshToken);
  return {
    access_token: accessToken,
    ...(!state.options.noRefreshToken && { refresh_token: refreshToken }),
    expires_in: state.options.expiresIn,
    scope: 'read:jira-work write:jira-work read:jira-user offline_access',
    token_type: 'Bearer',
  };
}

function bearer(req) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!match) return null;
  const expiresAt = state.accessTokens.get(match[1]);
  return expiresAt && expiresAt > Date.now() ? match[1] : null;
}

// ---- OAuth -------------------------------------------------------------------------------

function handleAuthorize(res, url) {
  const p = url.searchParams;
  const redirectUri = p.get('redirect_uri');
  const problems = [];
  if (p.get('client_id') !== FAKE_CLIENT_ID) problems.push('client_id');
  if (p.get('response_type') !== 'code') problems.push('response_type');
  if (p.get('audience') !== 'api.atlassian.com') problems.push('audience');
  if (p.get('prompt') !== 'consent') problems.push('prompt');
  if (!p.get('state')) problems.push('state');
  if (!(p.get('scope') || '').split(' ').includes('offline_access')) problems.push('scope');
  if (!redirectUri || problems.length) return send(res, 400, { error: 'invalid_request', problems });

  const back = new URL(redirectUri);
  back.searchParams.set('state', p.get('state'));
  if (state.options.consent === 'deny') {
    back.searchParams.set('error', 'access_denied');
    back.searchParams.set('error_description', 'User did not authorize the request');
  } else {
    const code = `fake-code-${crypto.randomBytes(12).toString('hex')}`;
    state.codes.set(code, { redirectUri, used: false });
    back.searchParams.set('code', code);
  }
  res.writeHead(302, { Location: back.toString() });
  res.end();
}

function handleToken(res, body) {
  if (body.client_id !== FAKE_CLIENT_ID || body.client_secret !== FAKE_CLIENT_SECRET) {
    return send(res, 401, { error: 'access_denied', error_description: 'Unauthorized' });
  }
  if (body.grant_type === 'authorization_code') {
    const entry = state.codes.get(body.code);
    if (!entry || entry.used || entry.redirectUri !== body.redirect_uri) {
      return send(res, 403, { error: 'invalid_grant', error_description: 'Invalid authorization code' });
    }
    entry.used = true;
    return send(res, 200, issueTokens());
  }
  if (body.grant_type === 'refresh_token') {
    if (!state.refreshTokens.has(body.refresh_token)) {
      return send(res, 403, { error: 'invalid_grant', error_description: 'Unknown or invalid refresh token.' });
    }
    state.refreshTokens.delete(body.refresh_token); // rotating refresh tokens
    state.refreshes += 1;
    return send(res, 200, issueTokens());
  }
  return send(res, 400, { error: 'unsupported_grant_type' });
}

// ---- Jira REST API ---------------------------------------------------------------------------

const projectEntries = () => Object.entries(PROJECTS).map(([key, project]) => ({ key, ...project }));

function fieldsOf(projectKey, issueTypeId) {
  return PROJECTS[projectKey]?.issueTypes[issueTypeId]?.fields || null;
}

function isAdf(value) {
  return value && value.type === 'doc' && value.version === 1 && Array.isArray(value.content);
}

function validateCreate(fields) {
  const errors = {};
  const projectKey = fields?.project?.key || projectEntries().find((p) => p.id === fields?.project?.id)?.key;
  const project = PROJECTS[projectKey];
  if (!project) return { status: 400, errors: { project: 'valid project is required' } };
  const issueType = project.issueTypes[fields.issuetype?.id];
  if (!issueType) return { status: 400, errors: { issuetype: 'valid issue type is required' } };
  if (!project.permissions.CREATE_ISSUES) return { status: 403, messages: ['You do not have permission to create issues in this project.'] };

  const meta = new Map(issueType.fields.map((f) => [f.fieldId, f]));
  for (const [fieldId, value] of Object.entries(fields)) {
    const field = meta.get(fieldId);
    if (!field) {
      errors[fieldId] = `Field '${fieldId}' cannot be set. It is not on the appropriate screen, or unknown.`;
      continue;
    }
    if (fieldId === 'summary' && (typeof value !== 'string' || !value.trim() || value.length > 255 || /\n/.test(value))) {
      errors.summary = 'Summary must be a single line of at most 255 characters.';
    }
    if (fieldId === 'description' && !isAdf(value)) errors.description = 'Operation value must be an Atlassian Document (see the Atlassian Document Format).';
    if (fieldId === 'priority' && !field.allowedValues.some((p) => p.id === value?.id)) errors.priority = 'Specify a valid priority.';
    if (fieldId === 'labels' && (!Array.isArray(value) || value.some((l) => typeof l !== 'string' || /\s/.test(l)))) {
      errors.labels = 'The label cannot contain spaces.';
    }
    if (field.schema.type === 'option' && !field.allowedValues.some((o) => o.id === value?.id)) errors[fieldId] = `Option id '${value?.id}' is not valid.`;
    if (field.schema.type === 'number' && typeof value !== 'number') errors[fieldId] = 'Operation value must be a number.';
    if (field.schema.custom?.endsWith(':textfield') && typeof value !== 'string') errors[fieldId] = 'Operation value must be a string.';
  }
  for (const field of issueType.fields) {
    if (field.required && !field.hasDefaultValue && fields[field.fieldId] === undefined) errors[field.fieldId] = `${field.name} is required.`;
  }
  if (Object.keys(errors).length) return { status: 400, errors };
  return { project, projectKey };
}

function createIssue(fields, projectKey) {
  state.issueCounters[projectKey] = (state.issueCounters[projectKey] || 0) + 1;
  const id = String(state.nextIssueId++);
  const key = `${projectKey}-${state.issueCounters[projectKey]}`;
  const issue = { id, key, projectKey, fields, labels: fields.labels || [], attachments: [], createdAt: new Date().toISOString() };
  state.issues.push(issue);
  return issue;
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
  return { field: header[1], filename: header[2], mimeType: header[3], size: end - start, firstBytes: raw.subarray(start, start + 8).toString('hex') };
}

async function handleJira(req, res, url, rawBody) {
  const match = /^\/ex\/jira\/([^/]+)(\/rest\/api\/3\/.*)$/.exec(url.pathname);
  if (!match) return jiraError(res, 404, ['Not found']);
  if (!bearer(req)) return send(res, 401, { code: 401, message: 'Unauthorized; scope does not match' });
  if (match[1] !== FAKE_CLOUD_ID) return jiraError(res, 404, ['Site not found']);
  const path = match[2];
  const method = req.method;
  const json = () => {
    try {
      return JSON.parse(rawBody.toString('utf8') || '{}');
    } catch {
      return null;
    }
  };

  // Injected failures (rate limits, outages, timeouts…).
  const failure = state.failures.find((f) => (!f.method || f.method === method) && new RegExp(f.path).test(path));
  if (failure) {
    failure.times -= 1;
    if (failure.times <= 0) state.failures.splice(state.failures.indexOf(failure), 1);
    if (failure.mode === 'create-then-hang' && path === '/rest/api/3/issue') {
      const body = json();
      const check = validateCreate(body?.fields);
      if (!check.status) createIssue(body.fields, check.projectKey);
      await sleep(failure.delayMs || 5000);
      return send(res, 504, { errorMessages: ['Gateway timeout'] });
    }
    if (failure.delayMs) await sleep(failure.delayMs);
    return send(res, failure.status || 503, failure.body ?? { errorMessages: ['Injected failure'] }, failure.headers || {});
  }

  if (method === 'GET' && path === '/rest/api/3/myself') {
    return send(res, 200, { accountId: '5b10ac8d82e05b22cc7d4ef5', displayName: 'Quinn Tester', emailAddress: 'quinn.tester@example.com', active: true });
  }

  if (method === 'GET' && path === '/rest/api/3/project/search') {
    const query = (url.searchParams.get('query') || '').toLowerCase();
    const createOnly = url.searchParams.get('action') === 'create';
    let projects = projectEntries().filter((p) => !createOnly || p.permissions.CREATE_ISSUES);
    if (!state.options.createProjectsVisible) projects = [];
    if (query) projects = projects.filter((p) => p.key.toLowerCase().includes(query) || p.name.toLowerCase().includes(query));
    const startAt = Number(url.searchParams.get('startAt')) || 0;
    const maxResults = Number(url.searchParams.get('maxResults')) || 50;
    const page = projects.slice(startAt, startAt + maxResults);
    return send(res, 200, {
      values: page.map((p) => ({ id: p.id, key: p.key, name: p.name, avatarUrls: { '24x24': `${FAKE_SITE_URL}/avatar/${p.id}` } })),
      startAt,
      maxResults,
      total: projects.length,
      isLast: startAt + page.length >= projects.length,
    });
  }

  let m;
  if (method === 'GET' && (m = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/.exec(path))) {
    const project = PROJECTS[decodeURIComponent(m[1])];
    if (!project) return jiraError(res, 404, [`No project could be found with key '${m[1]}'.`]);
    const issueTypes = Object.entries(project.issueTypes).map(([id, t]) => ({ id, name: t.name, subtask: Boolean(t.subtask), description: `${t.name} issues` }));
    return send(res, 200, { issueTypes, maxResults: 100, startAt: 0, total: issueTypes.length });
  }
  if (method === 'GET' && (m = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes\/([^/]+)$/.exec(path))) {
    const fields = fieldsOf(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
    if (!fields) return jiraError(res, 404, ['Issue type not found in this project.']);
    return send(res, 200, { fields, maxResults: 100, startAt: 0, total: fields.length });
  }

  if (method === 'GET' && path === '/rest/api/3/mypermissions') {
    const project = PROJECTS[url.searchParams.get('projectKey')];
    if (!project) return jiraError(res, 404, ['No project could be found.']);
    const permissions = {};
    for (const name of (url.searchParams.get('permissions') || '').split(',').filter(Boolean)) {
      permissions[name] = { key: name, havePermission: Boolean(project.permissions[name]) };
    }
    return send(res, 200, { permissions });
  }

  if (method === 'GET' && path === '/rest/api/3/attachment/meta') {
    return send(res, 200, { enabled: state.options.attachmentsEnabled, uploadLimit: 10_485_760 });
  }

  if (method === 'POST' && path === '/rest/api/3/issue') {
    const body = json();
    if (!body || typeof body.fields !== 'object') return jiraError(res, 400, ['Invalid request payload.']);
    const check = validateCreate(body.fields);
    if (check.status) return send(res, check.status, { errorMessages: check.messages || [], errors: check.errors || {} });
    const issue = createIssue(body.fields, check.projectKey);
    return send(res, 201, { id: issue.id, key: issue.key, self: `${FAKE_SITE_URL}/rest/api/3/issue/${issue.id}` });
  }

  if (method === 'POST' && (m = /^\/rest\/api\/3\/issue\/([^/]+)\/attachments$/.exec(path))) {
    if (req.headers['x-atlassian-token'] !== 'no-check') return jiraError(res, 403, ['XSRF check failed']);
    const issue = state.issues.find((i) => i.key === decodeURIComponent(m[1]) || i.id === decodeURIComponent(m[1]));
    if (!issue) return jiraError(res, 404, ['Issue does not exist or you do not have permission to see it.']);
    if (!PROJECTS[issue.projectKey].permissions.CREATE_ATTACHMENTS) return jiraError(res, 403, ['You do not have permission to create attachments for this issue.']);
    if (!state.options.attachmentsEnabled) return jiraError(res, 403, ['Attachments are disabled.']);
    const file = parseMultipart(req, rawBody);
    if (!file || file.field !== 'file') return jiraError(res, 400, ['No file was sent in the "file" field.']);
    const attachment = { id: String(30000 + state.issues.flatMap((i) => i.attachments).length), filename: file.filename, size: file.size, mimeType: file.mimeType, firstBytes: file.firstBytes };
    issue.attachments.push(attachment);
    return send(res, 200, [attachment]);
  }

  if (method === 'POST' && path === '/rest/api/3/search/jql') {
    const body = json() || {};
    const projectMatch = /project\s*=\s*"?([A-Z0-9_]+)"?/.exec(body.jql || '');
    const labelMatch = /labels\s*=\s*"([^"]+)"/.exec(body.jql || '');
    if (!projectMatch) return jiraError(res, 400, ['Unbounded JQL queries are not allowed here.']);
    const issues = state.issues.filter((i) => i.projectKey === projectMatch[1] && (!labelMatch || i.labels.includes(labelMatch[1])));
    return send(res, 200, { issues: issues.map((i) => ({ id: i.id, key: i.key, fields: { summary: i.fields.summary } })), isLast: true });
  }

  return jiraError(res, 404, [`Fake Jira has no route ${method} ${path}`]);
}

// ---- server ---------------------------------------------------------------------------------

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
      if (!url.pathname.startsWith('/__')) {
        state.requests.unshift({
          method: req.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          hasBearer: /^Bearer /.test(req.headers.authorization || ''),
          body: url.pathname.endsWith('/attachments') ? `[multipart ${raw.length} bytes]` : raw.toString('utf8').slice(0, 20_000),
        });
        state.requests.length = Math.min(state.requests.length, 300);
      }

      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, { fakeJira: true });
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
      if (req.method === 'POST' && url.pathname === '/__expire-access-tokens') {
        state.accessTokens.clear();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/__revoke') {
        state.accessTokens.clear();
        state.refreshTokens.clear();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/__state') {
        return send(res, 200, {
          issues: state.issues,
          tokensIssued: state.tokensIssued,
          refreshes: state.refreshes,
          validAccessTokens: [...state.accessTokens.keys()],
          validRefreshTokens: [...state.refreshTokens],
          requests: state.requests,
        });
      }

      if (req.method === 'GET' && url.pathname === '/authorize') return handleAuthorize(res, url);
      if (req.method === 'POST' && url.pathname === '/oauth/token') return handleToken(res, parse());
      if (req.method === 'GET' && url.pathname === '/oauth/token/accessible-resources') {
        if (!bearer(req)) return send(res, 401, { code: 401, message: 'Unauthorized' });
        return send(res, 200, [
          { id: FAKE_CLOUD_ID, url: FAKE_SITE_URL, name: 'bugsnap-test', scopes: ['read:jira-work', 'write:jira-work', 'read:jira-user'], avatarUrl: `${FAKE_SITE_URL}/avatar.png` },
        ]);
      }
      if (url.pathname.startsWith('/ex/jira/')) return await handleJira(req, res, url, raw);
      return send(res, 404, { error: `Fake Jira has no route ${req.method} ${url.pathname}` });
    } catch (error) {
      send(res, 500, { errorMessages: [`Fake Jira error: ${error.message}`] });
    }
  });
});

server.listen(PORT, () => console.log(`[fake-jira] listening on http://localhost:${PORT}`));
