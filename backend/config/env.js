// Loads environment variables from backend/.env and exposes them as a single
// config object. Every other file imports from here instead of reading
// process.env directly, so all configuration lives in one place.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

dotenv.config({ path: path.join(BACKEND_ROOT, '.env'), quiet: true });

function parseBoolean(value, defaultValue) {
  if (value === undefined || value === '') return defaultValue;
  return ['true', '1', 'yes'].includes(String(value).toLowerCase());
}

// Relative paths are resolved from the backend folder; absolute paths are used as-is.
function resolveDir(value, defaultDir) {
  return path.resolve(BACKEND_ROOT, value || defaultDir);
}

const maxScreenshotMb = Number(process.env.MAX_SCREENSHOT_MB) || 10;
// Instant Replay screen recordings (WebM). 0 days = keep recordings until their bug is deleted.
const maxRecordingMb = Math.min(Number(process.env.MAX_RECORDING_MB) || 50, 500);
const recordingRetentionDays = Math.max(0, Math.floor(Number(process.env.RECORDING_RETENTION_DAYS) || 0));

// "critical:Highest,high:High" → { critical: 'Highest', high: 'High' }
function parseSeverityPriorityMap(value) {
  const map = {};
  for (const pair of String(value || '').split(',')) {
    const [severity, priority] = pair.split(':').map((part) => part?.trim());
    if (severity && priority) map[severity.toLowerCase()] = priority;
  }
  return map;
}

const DEFAULT_SEVERITY_PRIORITY_MAP = 'critical:Highest,high:High,medium:Medium,low:Low';

const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,

  // Comma-separated list of origins allowed to call the API from a browser.
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5180')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  // Allow pages of unpacked Chrome extensions (chrome-extension://<id>) to call the API.
  // An unpacked extension's ID depends on its folder, so it can't be listed in advance.
  allowExtensionOrigins: parseBoolean(process.env.ALLOW_EXTENSION_ORIGINS, true),

  // PostgreSQL connection. The password is NEVER logged or sent to clients.
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 5432,
    database: process.env.DB_NAME || 'bugsnap_ai',
    user: process.env.DB_USER || 'bugsnap',
    password: process.env.DB_PASSWORD || '',
    ssl: parseBoolean(process.env.DB_SSL, false),
    poolMax: Number(process.env.DB_POOL_MAX) || 10,
    connectionTimeoutMs: Number(process.env.DB_CONNECTION_TIMEOUT_MS) || 5000,
  },

  // Gemini AI. The key is NEVER logged or sent to clients.
  // There is deliberately no default model: set GEMINI_MODEL to a model your key
  // supports (list them with "npm run ai:models").
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || '',
    // Only set for tests or a proxy; empty = Google's official endpoint.
    baseUrl: process.env.GEMINI_BASE_URL || '',
    timeoutMs: Number(process.env.GEMINI_TIMEOUT_MS) || 60_000,
    // Including the first try. Only temporary server errors (5xx) are retried.
    maxAttempts: Math.max(1, Number(process.env.GEMINI_MAX_ATTEMPTS) || 2),
    // Screenshots can show personal data that text redaction can't remove.
    sendScreenshot: parseBoolean(process.env.GEMINI_SEND_SCREENSHOT, false),
  },

  storage: {
    // Screenshots are stored as files here (the database keeps only the file name).
    uploadsDir: resolveDir(process.env.UPLOADS_DIR, 'uploads'),
    // Milestone 3-4 capture JSON files; only read by "npm run db:import-files".
    legacyDataDir: resolveDir(process.env.DATA_DIR, 'data'),
  },

  // Jira Cloud (OAuth 2.0 3LO). The client secret, the encryption key and every
  // Jira token are NEVER logged or sent to clients.
  jira: {
    clientId: process.env.JIRA_CLIENT_ID || '',
    clientSecret: process.env.JIRA_CLIENT_SECRET || '',
    // Must exactly match the callback URL registered in the Atlassian developer console.
    redirectUri: process.env.JIRA_REDIRECT_URI || `http://localhost:${Number(process.env.PORT) || 5000}/api/jira/oauth/callback`,
    // 32 random bytes (base64). Encrypts the stored tokens. Create one with "npm run jira:key".
    tokenEncryptionKey: process.env.JIRA_TOKEN_ENCRYPTION_KEY || '',
    scopes: 'read:jira-work write:jira-work read:jira-user offline_access',
    // Optional: which site to use when the account can access several Jira sites.
    siteUrl: (process.env.JIRA_SITE_URL || '').replace(/\/+$/, ''),
    // Severity → Jira priority NAME (matched case-insensitively against the project's priorities).
    severityPriorityMap: parseSeverityPriorityMap(process.env.JIRA_SEVERITY_PRIORITY_MAP || DEFAULT_SEVERITY_PRIORITY_MAP),
    // Optional custom field (e.g. customfield_10050) that receives the BugSnap AI capture ID.
    captureIdField: process.env.JIRA_CAPTURE_ID_FIELD || '',
    timeoutMs: Number(process.env.JIRA_TIMEOUT_MS) || 20_000,
    // Only set for tests (fake Jira server); empty = Atlassian's official endpoints.
    authBaseUrl: (process.env.JIRA_AUTH_BASE_URL || 'https://auth.atlassian.com').replace(/\/+$/, ''),
    apiBaseUrl: (process.env.JIRA_API_BASE_URL || 'https://api.atlassian.com').replace(/\/+$/, ''),
  },

  // FlowPilot (FDETracker): BugSnap AI creates Bug work items there with a dedicated
  // FlowPilot account. Its email and password are NEVER logged or sent to clients; the
  // FlowPilot access token lives only in the backend's memory.
  flowpilot: {
    apiUrl: (process.env.FLOWPILOT_API_URL || 'http://localhost:8001').replace(/\/+$/, ''),
    // Used only to build links to work items (…/work-items/<id>).
    webUrl: (process.env.FLOWPILOT_WEB_URL || 'http://localhost:5173').replace(/\/+$/, ''),
    email: process.env.FLOWPILOT_EMAIL || '',
    password: process.env.FLOWPILOT_PASSWORD || '',
    projectKey: (process.env.FLOWPILOT_PROJECT_KEY || 'BUGSNAP').trim().toUpperCase(),
    timeoutMs: Number(process.env.FLOWPILOT_TIMEOUT_MS) || 15_000,
    // After FlowPilot rejects the email/password, no new sign-in is tried for this long.
    loginCooldownMs: Number(process.env.FLOWPILOT_LOGIN_COOLDOWN_MS) || 60_000,
  },

  // AI QA Agent. Feature detection reads git history from this local repository only
  // (default: the BugSnap AI repository this backend belongs to). Git runs without a shell,
  // with fixed arguments, and nothing typed in the dashboard reaches a command line.
  qaAgent: {
    repoDir: path.resolve(BACKEND_ROOT, process.env.QA_AGENT_REPO_DIR || '..'),
    gitTimeoutMs: Number(process.env.QA_AGENT_GIT_TIMEOUT_MS) || 15_000,
    // A full test design (up to 40 cases) or automation plan is a long answer: it gets more time than
    // one bug analysis (GEMINI_TIMEOUT_MS).
    aiTimeoutMs: Number(process.env.QA_AGENT_AI_TIMEOUT_MS) || 300_000,
    // Fully automatic runs that hit the AI rate limit or daily quota wait and resume by themselves, for
    // at most this long without progress (default 25 hours: a used-up daily quota resets within a day).
    aiQuotaMaxWaitMs: Number(process.env.QA_AGENT_AI_QUOTA_MAX_WAIT_MS) || 25 * 60 * 60_000,
    // Phase 3: generated tests run only against an isolated QA instance of BugSnap that the agent
    // starts itself (own ports, own database emptied before every run). Never your real data.
    workDir: resolveDir(process.env.QA_AGENT_WORK_DIR, '.qa-agent'),
    // The QA instance started by the agent sets this, so it cannot start QA instances of its own.
    executionDisabled: parseBoolean(process.env.QA_AGENT_EXECUTION_DISABLED, false),
    environment: {
      backendPort: Number(process.env.QA_AGENT_ENV_BACKEND_PORT) || 5120,
      frontendPort: Number(process.env.QA_AGENT_ENV_FRONTEND_PORT) || 5121,
      database: process.env.QA_AGENT_ENV_DB || 'bugsnap_ai_qa_run',
      startTimeoutMs: Number(process.env.QA_AGENT_ENV_START_TIMEOUT_MS) || 120_000,
      // Stopped after this long without use, to free memory and ports.
      idleStopMs: Number(process.env.QA_AGENT_ENV_IDLE_STOP_MS) || 15 * 60_000,
    },
    execution: {
      maxWorkers: Math.min(Math.max(Number(process.env.QA_AGENT_MAX_WORKERS) || 2, 1), 4),
      testTimeoutMs: Number(process.env.QA_AGENT_TEST_TIMEOUT_MS) || 30_000,
      runTimeoutMs: Number(process.env.QA_AGENT_RUN_TIMEOUT_MS) || 10 * 60_000,
      maxCasesPerRun: 50,
      // Playwright trace of each FAILED test (on the isolated QA instance only). Traces are not masked.
      traces: (process.env.QA_AGENT_TRACES || 'on-failure').trim().toLowerCase() === 'off' ? 'off' : 'on-failure',
    },
    // After each local git commit, the post-commit hook asks this backend to run the related, already
    // approved tests (npm run qa:hook:install). Set to false to ignore those requests.
    commitTrigger: {
      enabled: parseBoolean(process.env.QA_COMMIT_TRIGGER_ENABLED, true),
    },
    // Fully automatic mode for commits: the agent infers missing requirements with the AI (sending the
    // changed code to Gemini), approves its own test cases, runs data-changing tests on the isolated QA
    // instance and creates bugs for product defects, all without a person. Agent runs started from the
    // dashboard keep their approval steps. false = commits only run related approved tests, and an
    // "Acceptance:" section starts an agent run that waits for a person.
    autonomous: parseBoolean(process.env.QA_AGENT_AUTONOMOUS, true),
    // CI/CD pipelines (.github/workflows/qa-agent.yml → scripts/qa-ci.js → /api/qa-agent/ci). Pipelines only
    // run approved tests; AI may design DRAFT test cases and analyse failures, never approve anything.
    ci: {
      enabled: parseBoolean(process.env.QA_CI_ENABLED, true),
      // true only inside a CI job (throw-away database): allows importing the approved-test catalog.
      runner: parseBoolean(process.env.QA_CI_RUNNER, false),
      // AI in pipelines, when a Gemini key is configured (never for pull requests from forks).
      ai: parseBoolean(process.env.QA_CI_AI, true),
      pipelineTimeoutMs: Number(process.env.QA_CI_PIPELINE_TIMEOUT_MS) || 45 * 60_000,
      gatesFile: process.env.QA_CI_GATES_FILE || 'qa/quality-gates.json',
      catalogFile: process.env.QA_CI_CATALOG_FILE || 'qa/catalog.json',
      artifactName: 'qa-agent-results',
      // "Sync from GitHub" in the dashboard: imports finished CI pipelines from their artifacts.
      // The token needs read access to Actions only; it is never logged or sent to the browser.
      github: {
        repository: process.env.QA_CI_GITHUB_REPOSITORY || '',
        token: process.env.QA_CI_GITHUB_TOKEN || '',
        workflow: process.env.QA_CI_GITHUB_WORKFLOW || 'qa-agent.yml',
        apiUrl: (process.env.QA_CI_GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
      },
    },
  },

  // Where the dashboard runs (the Jira OAuth callback sends the browser back there).
  frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:5180').replace(/\/+$/, ''),

  maxScreenshotMb,
  maxScreenshotBytes: maxScreenshotMb * 1024 * 1024,
  maxRecordingMb,
  maxRecordingBytes: maxRecordingMb * 1024 * 1024,
  recordingRetentionDays,
};

export default config;
