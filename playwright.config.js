import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Tests run their OWN servers and databases, so they never touch your dev
// servers (5000 / 5180) or your real data (bugsnap_ai database, backend/uploads).
// Requires the local PostgreSQL server to be running: npm run db:start
//
//   5100  test backend       DB bugsnap_ai_test            ← extension, API and db tests
//   5101  dashboard backend  DB bugsnap_ai_dashboard_test  ← dashboard tests only (they
//                            check exact totals, so nothing else may add captures)
//   5174  test dashboard     React app wired to the 5101 backend
//   5500  test pages         controlled pages with deliberate JS errors
//   5199  fake Gemini API    deterministic AI answers (tests/mocks/fakeGeminiServer.js)
//   5175  workflow dashboard PRODUCTION build of the React app, wired to the 5100 backend,
//                            so the extension and the dashboard share data (tests/e2e/workflow.spec.js)
//   5198  fake Jira          fake Atlassian OAuth + Jira Cloud REST API (tests/mocks/fakeJiraServer.js)
//   5110  Jira backend       DB bugsnap_ai_jira_test, connected to the fake Jira ← tests/jira only
//   5176  Jira dashboard     React app wired to the 5110 backend (Jira screens switched on)
//   5197  fake FlowPilot     fake FlowPilot / FDETracker API (tests/mocks/fakeFlowPilotServer.js)
//   5112  FlowPilot backend  DB bugsnap_ai_flowpilot_test, connected to the fake FlowPilot ← tests/flowpilot only
//   5177  FlowPilot dashboard React app wired to the 5112 backend
//   5195  fake GitHub        fake GitHub REST API + artifact storage (tests/mocks/fakeGithubServer.js)
//   5130  CI runner backend  DB bugsnap_ai_ci_test, QA_CI_RUNNER=true: like the backend a GitHub
//                            Actions job starts (empty database, catalog import) ← tests/ci only
//   5131  CI dashboard       DB bugsnap_ai_ci_dashboard_test: imports the runner's results from the
//                            fake GitHub ("Sync from GitHub") ← tests/ci only
//   5179  CI dashboard app   React app wired to the 5131 backend
export const TEST_BACKEND_URL = 'http://localhost:5100';
export const CI_RUNNER_URL = 'http://localhost:5130';
export const CI_DASHBOARD_URL = 'http://localhost:5131';
export const CI_FRONTEND_URL = 'http://localhost:5179';
export const FAKE_GITHUB_URL = 'http://localhost:5195';
export const FAKE_GITHUB_REPOSITORY = 'bugsnap-tests/bugsnap-ai';
export const FLOWPILOT_BACKEND_URL = 'http://localhost:5112';
export const FLOWPILOT_FRONTEND_URL = 'http://localhost:5177';
export const FAKE_FLOWPILOT_URL = 'http://localhost:5197';
export const FLOWPILOT_DATABASE = 'bugsnap_ai_flowpilot_test';
export const JIRA_BACKEND_URL = 'http://localhost:5110';
export const JIRA_FRONTEND_URL = 'http://localhost:5176';
export const FAKE_JIRA_URL = 'http://localhost:5198';
export const JIRA_DATABASE = 'bugsnap_ai_jira_test';
export const DASHBOARD_BACKEND_URL = 'http://localhost:5101';
export const TEST_FRONTEND_URL = 'http://localhost:5174';
export const TEST_PAGES_URL = 'http://localhost:5500';
export const FAKE_GEMINI_URL = 'http://localhost:5199';
export const WORKFLOW_FRONTEND_URL = 'http://localhost:5175';

export const TEST_DATABASE = 'bugsnap_ai_test';
export const DASHBOARD_DATABASE = 'bugsnap_ai_dashboard_test';

export const TEST_STORAGE_DIR = path.join(ROOT, '.test-storage');
export const DASHBOARD_STORAGE_DIR = path.join(TEST_STORAGE_DIR, 'dashboard');
const WORKFLOW_BUILD_DIR = path.join(TEST_STORAGE_DIR, 'workflow-dashboard');

// Test backends use the real Gemini SDK, pointed at the fake Gemini server.
// A short timeout keeps the timeout tests fast. No real API key is involved.
const fakeGeminiEnv = {
  GEMINI_API_KEY: 'fake-test-key',
  GEMINI_MODEL: 'fake-gemini-model',
  GEMINI_BASE_URL: FAKE_GEMINI_URL,
  GEMINI_TIMEOUT_MS: '3000',
  GEMINI_MAX_ATTEMPTS: '2',
  GEMINI_SEND_SCREENSHOT: 'false',
  // Jira is OFF for the 5100/5101 backends, even if backend/.env configures a real Jira
  // (dotenv never overrides variables that are already set, even to an empty value).
  JIRA_CLIENT_ID: '',
  JIRA_CLIENT_SECRET: '',
  JIRA_TOKEN_ENCRYPTION_KEY: '',
  JIRA_SITE_URL: '',
  JIRA_CAPTURE_ID_FIELD: '',
  JIRA_AUTH_BASE_URL: '',
  JIRA_API_BASE_URL: '',
  // FlowPilot is OFF too: tests must never reach a real FlowPilot with real credentials.
  FLOWPILOT_EMAIL: '',
  FLOWPILOT_PASSWORD: '',
  FLOWPILOT_API_URL: 'http://localhost:5999',
  // AI QA Agent phase 3: test backends never start a QA instance unless their own settings say so.
  QA_AGENT_EXECUTION_DISABLED: 'true',
  // CI/CD: never a real GitHub repository or token from backend/.env.
  QA_CI_RUNNER: 'false',
  QA_CI_GITHUB_REPOSITORY: '',
  QA_CI_GITHUB_TOKEN: '',
  QA_CI_GITHUB_API_URL: '',
};

// AI QA Agent phase 3: each test backend that runs generated tests gets its own QA instance
// (ports, throw-away database, work folder), so they never collide with each other or with the
// QA instance of your development backend (5120/5121, bugsnap_ai_qa_run).
const qaInstanceEnv = (backendPort, frontendPort, database, folder) => ({
  QA_AGENT_EXECUTION_DISABLED: 'false',
  QA_AGENT_ENV_BACKEND_PORT: String(backendPort),
  QA_AGENT_ENV_FRONTEND_PORT: String(frontendPort),
  QA_AGENT_ENV_DB: database,
  QA_AGENT_WORK_DIR: path.join(TEST_STORAGE_DIR, folder),
  QA_AGENT_ENV_IDLE_STOP_MS: '120000',
});

// The FlowPilot test backend talks to the fake FlowPilot. The account below exists only
// in the fake server and protects nothing real.
export const FLOWPILOT_TEST_ENV = {
  ...fakeGeminiEnv,
  PORT: '5112',
  DB_NAME: FLOWPILOT_DATABASE,
  UPLOADS_DIR: path.join(TEST_STORAGE_DIR, 'flowpilot', 'uploads'),
  CORS_ORIGINS: FLOWPILOT_FRONTEND_URL,
  FRONTEND_URL: FLOWPILOT_FRONTEND_URL,
  FLOWPILOT_API_URL: FAKE_FLOWPILOT_URL,
  FLOWPILOT_WEB_URL: 'http://localhost:5173',
  FLOWPILOT_EMAIL: 'bugsnap-bot@flowpilot.example.com',
  FLOWPILOT_PASSWORD: 'fake-flowpilot-password',
  FLOWPILOT_PROJECT_KEY: 'BUGSNAP',
  // Short, so the timeout and wrong-password tests are fast.
  FLOWPILOT_TIMEOUT_MS: '2000',
  FLOWPILOT_LOGIN_COOLDOWN_MS: '1500',
};

// The Jira test backend talks to the fake Jira server. The client ID/secret and the
// encryption key below are TEST-ONLY values and protect nothing real.
export const JIRA_TEST_ENV = {
  ...fakeGeminiEnv,
  PORT: '5110',
  DB_NAME: JIRA_DATABASE,
  UPLOADS_DIR: path.join(TEST_STORAGE_DIR, 'jira', 'uploads'),
  CORS_ORIGINS: JIRA_FRONTEND_URL,
  FRONTEND_URL: JIRA_FRONTEND_URL,
  JIRA_CLIENT_ID: 'fake-jira-client-id',
  JIRA_CLIENT_SECRET: 'fake-jira-client-secret',
  JIRA_REDIRECT_URI: `${JIRA_BACKEND_URL}/api/jira/oauth/callback`,
  JIRA_TOKEN_ENCRYPTION_KEY: 'dGVzdC1vbmx5LWppcmEta2V5LTMyLWJ5dGVzLWxvbmc=',
  JIRA_AUTH_BASE_URL: FAKE_JIRA_URL,
  JIRA_API_BASE_URL: FAKE_JIRA_URL,
  JIRA_CAPTURE_ID_FIELD: 'customfield_10050',
  JIRA_SEVERITY_PRIORITY_MAP: 'critical:Highest,high:High,medium:Medium,low:Low',
  // Short, so the "Jira did not answer" tests are fast.
  JIRA_TIMEOUT_MS: '2000',
};

// CI/CD tests: a backend like the one a GitHub Actions job starts (runner mode, its own QA instance)...
export const CI_RUNNER_ENV = {
  ...fakeGeminiEnv,
  PORT: '5130',
  DB_NAME: 'bugsnap_ai_ci_test',
  ...qaInstanceEnv(5144, 5145, 'bugsnap_ai_qa_run_ci_test', 'qa-agent-ci'),
  QA_AGENT_AUTONOMOUS: 'false',
  QA_CI_RUNNER: 'true',
  UPLOADS_DIR: path.join(TEST_STORAGE_DIR, 'ci-runner', 'uploads'),
  CORS_ORIGINS: '',
};
// ...and a dashboard backend that imports its results from the fake GitHub. The token below is a
// TEST-ONLY value that only the fake GitHub accepts.
export const CI_DASHBOARD_ENV = {
  ...fakeGeminiEnv,
  PORT: '5131',
  DB_NAME: 'bugsnap_ai_ci_dashboard_test',
  QA_AGENT_WORK_DIR: path.join(TEST_STORAGE_DIR, 'qa-agent-ci-dashboard'),
  UPLOADS_DIR: path.join(TEST_STORAGE_DIR, 'ci-dashboard', 'uploads'),
  CORS_ORIGINS: CI_FRONTEND_URL,
  FRONTEND_URL: CI_FRONTEND_URL,
  QA_CI_GITHUB_REPOSITORY: FAKE_GITHUB_REPOSITORY,
  QA_CI_GITHUB_TOKEN: 'fake-github-token-for-tests',
  QA_CI_GITHUB_API_URL: FAKE_GITHUB_URL,
};

// Migrate, empty the test database, then start the API.
const startTestBackend = 'npm --prefix backend run db:migrate && npm --prefix backend run db:reset-test && npm --prefix backend start';

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/global-setup.js',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,

  // "list" prints results in the terminal; "html" creates a browsable report.
  // "json" feeds the test summary page (npm run test:summary → test-summary/index.html).
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'test-summary/results.json' }],
  ],
  outputDir: 'test-results',

  use: {
    baseURL: TEST_FRONTEND_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      // Fast tests for plain JavaScript logic (no browser needed).
      name: 'unit',
      testDir: './tests/unit',
    },
    {
      name: 'api',
      testDir: './tests/api',
      use: { baseURL: TEST_BACKEND_URL },
    },
    {
      // Database layer: connection, constraints, duplicates, failures, migration of old files.
      name: 'db',
      testDir: './tests/db',
    },
    {
      name: 'e2e-chromium',
      testDir: './tests/e2e',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // Milestone 9: Jira Cloud integration against the fake Jira server.
      // One worker: the tests share one Jira connection (BugSnap AI has one per installation).
      name: 'jira',
      testDir: './tests/jira',
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'], baseURL: JIRA_FRONTEND_URL },
    },
    {
      // Milestone 9 (FlowPilot edition): FlowPilot / FDETracker integration against the fake FlowPilot.
      // One worker: the tests share one FlowPilot account session.
      name: 'flowpilot',
      testDir: './tests/flowpilot',
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'], baseURL: FLOWPILOT_FRONTEND_URL },
    },
    {
      // AI QA Agent CI/CD: the real CI command (scripts/qa-ci.js) against a runner-mode backend, real
      // Playwright runs, the fake GitHub, and the dashboard that imports the results.
      // One worker: one pipeline at a time on one QA instance, and the tests build on each other.
      name: 'ci',
      testDir: './tests/ci',
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'], baseURL: CI_FRONTEND_URL },
    },
  ],

  webServer: [
    {
      command: 'node tests/mocks/fakeGeminiServer.js',
      url: FAKE_GEMINI_URL,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: startTestBackend,
      url: `${TEST_BACKEND_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        ...fakeGeminiEnv,
        PORT: '5100',
        DB_NAME: TEST_DATABASE,
        ...qaInstanceEnv(5140, 5141, 'bugsnap_ai_qa_run_test', 'qa-agent-api'),
        // Commits run the whole pipeline without a person (QA-A14, QA-A15).
        QA_AGENT_AUTONOMOUS: 'true',
        UPLOADS_DIR: path.join(TEST_STORAGE_DIR, 'uploads'),
        // 5180: the default dashboard origin (CORS tests); 5175: the workflow dashboard.
        CORS_ORIGINS: `http://localhost:5180,${WORKFLOW_FRONTEND_URL}`,
      },
    },
    {
      command: startTestBackend,
      url: `${DASHBOARD_BACKEND_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        ...fakeGeminiEnv,
        PORT: '5101',
        DB_NAME: DASHBOARD_DATABASE,
        ...qaInstanceEnv(5142, 5143, 'bugsnap_ai_qa_run_dashboard_test', 'qa-agent-dashboard'),
        // Commits wait for a person here (QE-13); the API backend covers the fully automatic mode.
        QA_AGENT_AUTONOMOUS: 'false',
        UPLOADS_DIR: path.join(DASHBOARD_STORAGE_DIR, 'uploads'),
        CORS_ORIGINS: TEST_FRONTEND_URL,
      },
    },
    {
      command: 'npm --prefix frontend run dev -- --port 5174',
      url: TEST_FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_BASE_URL: DASHBOARD_BACKEND_URL },
    },
    {
      // Production build + "vite preview": the workflow test runs against the release build.
      command: `npm --prefix frontend run build -- --outDir "${WORKFLOW_BUILD_DIR}" --emptyOutDir && npm --prefix frontend run preview -- --port 5175 --strictPort --outDir "${WORKFLOW_BUILD_DIR}"`,
      url: WORKFLOW_FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_API_BASE_URL: TEST_BACKEND_URL },
    },
    {
      command: 'node tests/mocks/fakeJiraServer.js',
      url: FAKE_JIRA_URL,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: startTestBackend,
      url: `${JIRA_BACKEND_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: JIRA_TEST_ENV,
    },
    {
      command: 'npm --prefix frontend run dev -- --port 5176',
      url: JIRA_FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      // The Atlassian Jira screens are hidden by default; the Jira tests switch them on.
      env: { VITE_API_BASE_URL: JIRA_BACKEND_URL, VITE_ENABLE_JIRA: 'true' },
    },
    {
      command: 'node tests/mocks/fakeFlowPilotServer.js',
      url: FAKE_FLOWPILOT_URL,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: startTestBackend,
      url: `${FLOWPILOT_BACKEND_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: FLOWPILOT_TEST_ENV,
    },
    {
      command: 'npm --prefix frontend run dev -- --port 5177',
      url: FLOWPILOT_FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_BASE_URL: FLOWPILOT_BACKEND_URL },
    },
    {
      command: 'node tests/mocks/fakeGithubServer.js',
      url: `${FAKE_GITHUB_URL}/__state`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: startTestBackend,
      url: `${CI_RUNNER_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: CI_RUNNER_ENV,
    },
    {
      command: startTestBackend,
      url: `${CI_DASHBOARD_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: CI_DASHBOARD_ENV,
    },
    {
      command: 'npm --prefix frontend run dev -- --port 5179',
      url: CI_FRONTEND_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_BASE_URL: CI_DASHBOARD_URL },
    },
    {
      command: 'node scripts/serve-test-pages.js',
      url: TEST_PAGES_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
  ],
});
