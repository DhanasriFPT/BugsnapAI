# BugSnap AI

**Automated Bug Report and Evidence Collector**

BugSnap AI is a Chrome extension with a web dashboard. It helps QA engineers capture
website bugs, collect debugging evidence, and generate structured draft bug reports
with Gemini AI.

> **Current status: Milestone 9 — FlowPilot (FDETracker) integration.** All features are built and
> covered by automated tests (see *Running Playwright Tests* and the *Demonstration Guide*).
> The extension captures a screenshot and the page's JavaScript errors and saves them through
> the backend into **PostgreSQL** (screenshots stay as image files). The dashboard follows one
> four-step workflow: **Capture Bug → Generate AI Report → Review and Approve → Export or Create
> FlowPilot Bug**, with each bug on a single page (evidence beside the report).
> **Generate AI Report** sends redacted evidence to Gemini and saves a structured, versioned
> **draft** report (the capture's status becomes `analyzed`). QA engineers **edit** the draft,
> **approve** it explicitly, and **export** it as a sanitized PDF or JSON file; the original AI
> draft and the captured evidence are kept unchanged for traceability.
> **FlowPilot:** **Create FlowPilot Bug** creates a Bug work item in the team's FlowPilot
> (FDETracker) from an approved report, after you review every field and confirm; the work-item key
> and link are saved with the report. BugSnap AI signs in to FlowPilot with a dedicated,
> least-privilege account whose sign-in stays on the backend.
> **Atlassian Jira Cloud** (the first Milestone 9 edition) is hidden in the dashboard; its code and
> tests are kept (`VITE_ENABLE_JIRA=true` shows it again).

---

## Technology Stack

| Area             | Technology                                         |
|------------------|----------------------------------------------------|
| Chrome extension | JavaScript, Manifest V3                            |
| Frontend         | React, Vite, JavaScript, CSS                       |
| Backend          | Node.js, Express, JavaScript                       |
| Database         | PostgreSQL 17 (`pg` driver, plain SQL migrations)  |
| Screenshots      | Image files in `backend/uploads/screenshots`       |
| AI               | Gemini API (`@google/genai`, structured JSON output) |
| Exports          | PDFKit (PDF) and JSON, built on the backend        |
| Jira             | Jira Cloud REST API v3, Atlassian OAuth 2.0 (3LO), Node `fetch` (no extra library) |
| Test automation  | Playwright (+ pdf.js to read exported PDFs)        |
| Version control  | Git and GitHub                                     |

---

## Folder Structure

```
BugsnapAI/
├── chrome-extension/           Chrome extension (Manifest V3)
│   ├── manifest.json
│   ├── background.js           Background service worker
│   ├── icons/                  Logo (icon.svg) + generated PNG icons
│   ├── popup/                  Popup shown when the toolbar icon is clicked
│   │   ├── popup.html/.css/.js   Tab detection and buttons
│   │   ├── captureFlow.js        Screenshot + error collection → opens the capture form
│   │   └── urlUtils.js           Restricted-page detection
│   ├── capture/                Capture page (opens in a new tab)
│   │   ├── capture.html/.css/.js Screen 2 (Report Bug form) + Screen 3 (evidence preview)
│   │   └── formValidation.js     Form validation rules
│   ├── content/                Scripts that run inside websites
│   │   ├── error-collector.js    Listens for JavaScript errors (page's own JS world)
│   │   └── error-bridge.js       Keeps the errors and hands them to the popup
│   └── shared/                 Code used by the popup and the capture page
│       ├── config.js             Dashboard and backend URLs
│       ├── apiClient.js          Backend calls
│       ├── draftStore.js         Passes the capture from the popup to the form
│       └── environment.js        Browser/OS/language/timezone information
│
├── frontend/                   React dashboard (Vite + React Router)
│   └── src/
│       ├── pages/                DashboardPage (Screen 4), BugDetailsPage (Screens 5-8, 10-11 as tabs),
│       │                           SettingsPage (Screen 9: Jira integration), NotFoundPage
│       ├── components/           AiAnalysisPanel (6), ReportEditor (7), ExportPanel (8),
│       │                           JiraPanel (10 Send to Jira form, 11 result), Layout,
│       │                           StatCard, StatusBadge, ConfirmDialog, StateMessage, Icon…
│       ├── hooks/                useCaptureAnalysis, useReportEditor (edits survive tab switches)
│       ├── services/api.js       All backend calls (incl. export downloads)
│       ├── constants/statuses.js Capture statuses: Draft / Analyzed / Approved
│       ├── constants/reportRules.js Report statuses, choices and review rules (mirrors the backend)
│       └── utils/format.js       Date, ID and URL formatting
│
├── backend/                    Express REST API
│   ├── server.js / app.js      Start the server / configure Express
│   ├── config/env.js           Environment configuration
│   ├── db/
│   │   ├── pool.js               PostgreSQL connection pool + health check
│   │   ├── errors.js             Database errors → safe API errors
│   │   ├── migrator.js           Applies migrations in order, once
│   │   └── migrations/           Numbered SQL files (001 captures/reports, 002 report analysis_meta,
│   │                               003 report review/approval + AI draft protection, 004 Jira)
│   ├── routes/                 URL → controller mapping (jiraRoutes.js: /api/jira/…)
│   ├── controllers/            HTTP request/response
│   ├── services/               Business logic (captureService, analysisService, reportService,
│   │                             jiraConnectionService (OAuth), jiraIssueService (projects, submit))
│   ├── export/                 reportDocument.js (one sanitized export document), pdfReport.js (PDFKit)
│   ├── ai/                     Gemini analysis: evidence.js (what is sent), redact.js,
│   │                             prompt.js, reportSchema.js (validation), geminiClient.js
│   ├── jira/                   Jira Cloud: oauth.js (3LO), jiraClient.js (API + token refresh),
│   │                             tokenCrypto.js (AES-256-GCM), http.js, errors.js,
│   │                             fieldMapping.js (report → Jira fields), adf.js (text → ADF)
│   ├── flowpilot/              FlowPilot (FDETracker): client.js (sign-in, token in memory, calls),
│   │                             mapping.js (report → Bug work item, reviewer priority → FlowPilot priority)
│   ├── validators/             Input validation (captureValidator.js, reportValidator.js, jiraValidator.js)
│   ├── repositories/           Storage: postgresCapture/Report/JiraRepository + fileScreenshotStore
│   ├── constants/              Capture statuses
│   ├── middleware/             Error handling
│   ├── utils/                  Error classes
│   ├── scripts/                localPostgres, migrate, importFileCaptures, resetTestDatabase,
│   │                             listGeminiModels, generateJiraKey
│   ├── uploads/                (generated, git-ignored) screenshot images
│   └── data/                   (git-ignored) old Milestone 3-4 JSON files, kept after import
│
├── tests/
│   ├── unit/                   Plain JavaScript logic (incl. redaction, AI output checks) + manifest
│   ├── mocks/                  fakeGeminiServer.js / fakeJiraServer.js: deterministic stand-ins for
│   │                             the Gemini API and for Atlassian OAuth + the Jira Cloud REST API
│   ├── helpers/                Test data (captureData.js) and PDF text extraction (pdfText.js)
│   ├── api/                    Backend API tests (captures, AI, reports, boundaries/negative cases)
│   ├── db/                     Database tests (constraints, duplicates, failures, import)
│   ├── e2e/                    Browser tests (popup, capture flow, dashboard, Screens 5-8, and
│   │                             workflow.spec.js: the complete capture → export workflow)
│   ├── jira/                   Jira tests (hidden edition): oauth.spec.js, issues.spec.js, ui.spec.js
│   ├── flowpilot/              FlowPilot tests: api.spec.js (API), ui.spec.js (Settings, Create FlowPilot Bug on the bug page)
│   └── ci/                     QA Agent CI/CD: the real scripts/qa-ci.js with simulated GitHub events (fake GitHub)
│
├── test-pages/                 Controlled pages for testing (served on port 5500)
│   ├── index.html                Page with no errors
│   └── js-error-page.html        Page that deliberately throws JavaScript errors
├── scripts/                    generate-icons.js, serve-test-pages.js, test-summary.js,
│                                 qa-ci.js (QA Agent CI/CD command, run by the workflow)
├── qa/                         quality-gates.json and catalog.json (approved tests) read by QA Agent CI
├── .github/workflows/          qa-agent.yml: the QA Agent CI/CD pipeline (GitHub Actions)
├── playwright.config.js
└── package.json                Root scripts + Playwright dependency
```

**How a backend request flows:**
`routes/` → `controllers/` → `services/` → `repositories/` → PostgreSQL.
Each layer has one job. Only `repositories/` and `db/` know about SQL.

---

## Prerequisites

- **Node.js** 20 or newer (developed with v26.9.0): check with `node --version`
- **npm** (comes with Node.js)
- **Git**
- **Google Chrome** 111 or newer (to load the extension)

---

## Installation

```bash
npm run install:all              # root (Playwright), backend and frontend dependencies
npx playwright install chromium  # browser used by the tests (one time)
```

### Database setup (PostgreSQL)

BugSnap AI uses a **local PostgreSQL 17** server that runs as a normal program in your user
folder: no admin rights and no Windows service, and it only accepts connections from this computer.

1. Put the PostgreSQL 17 Windows binaries in `%LOCALAPPDATA%\BugSnapAI\postgres17\pgsql`
   (from the official "zip archive" at enterprisedb.com/download-postgresql-binaries;
   only the `bin`, `lib` and `share` folders are needed). Another location works with `PG_BIN_DIR`.
2. Run the one-time setup, then create the tables:

   ```bash
   npm run db:setup     # creates the cluster, starts it, creates the "bugsnap" user and databases,
                        # writes DB_* (with a random password) into backend/.env
   npm run db:migrate   # creates the tables
   ```

| Command | What it does |
|---|---|
| `npm run db:start` / `db:stop` / `db:status` | Start, stop or check the local server. **Start it after every computer restart.** |
| `npm run db:migrate` | Apply new migrations (safe to run any time) |
| `npm run db:import-files` | Copy old Milestone 3-4 JSON captures into PostgreSQL (safe to re-run) |

Databases: `bugsnap_ai` (your data), `bugsnap_ai_test`, `bugsnap_ai_dashboard_test` and
`bugsnap_ai_jira_test` (tests only). **Upgrading from Milestone 8:** run `npm run db:setup` once
(it keeps your password and only creates the missing `bugsnap_ai_jira_test` database), then
`npm run db:migrate` (adds the Jira tables).
Files: server in `%LOCALAPPDATA%\BugSnapAI\pgdata`, log in `%LOCALAPPDATA%\BugSnapAI\postgres.log`.
The superuser password (needed only for setup) is in `%LOCALAPPDATA%\BugSnapAI\postgres-superuser-password.txt`.

**Using another PostgreSQL server** (installed service, cloud database): create a database and
user, put them in the `DB_*` variables in `backend/.env` (set `DB_SSL=true` for cloud databases),
then run `npm run db:migrate`.

### Database schema

| Table | Purpose | Key rules |
|---|---|---|
| `captures` | One bug capture: description fields, page, environment (`jsonb`), JavaScript errors (`jsonb`), screenshot file name, timestamps | `id` UUID primary key; status is draft/analyzed/approved; title and description not blank; URL must be http(s); screenshot name must be `<uuid>.png/.jpg` and unique; `updated_at` maintained by a trigger. Indexed by `created_at` and `(status, created_at)` |
| `reports` | Structured bug reports for a capture. Each **Generate AI Report** adds a new version; `content` is the original AI draft, `analysis_meta` records how it was made (model, prompt version, evidence shared, redaction counts, timing, token usage); `review` is the QA engineer's edited report, with `priority`, `reviewed_at`, `approved_at` and an edit `revision` | References `captures` (deleted with it); unique `(capture_id, version)`; status draft/reviewed/approved; reviewed/approved need a review; approved needs `approved_at` and a priority; severity low/medium/high/critical; priority lowest…highest; a trigger refuses changes to `content`, `analysis_meta`, model, version |
| `jira_connections` | The one Jira Cloud connection of this installation: site, cloud ID, account display name, scopes, **encrypted** access/refresh tokens, expiry | Single row (`id = 1`); site must be https; tokens must be in the encrypted `v1:` format (plain text is refused); an active connection always has a token |
| `jira_oauth_states` | Pending **Connect Jira** attempts | Only the SHA-256 hash of the OAuth state is stored; expires after 10 minutes; deleted when used; the return path must be a dashboard path |
| `flowpilot_submissions` | The link between a report version and the FlowPilot Bug work item created from it: status, work-item ID/key/URL, priority sent, tracking label, attachment result, last error, attempts, `submitted_at`. Nothing secret | References `captures` and `reports` (deleted with them); **one row per report** (unique `report_id`), so a report can't create two work items; status pending/created/failed/unknown; priority LOW…CRITICAL; a created row always has the work-item ID, key, URL and submission time |
| `jira_submissions` | (Hidden Jira edition) The link between a report version and the Jira issue created from it: status, Jira issue ID/key/URL, tracking label, attachment result, last error, attempts, `submitted_at` | References `captures` and `reports` (deleted with them); **one row per report** (unique `report_id`) so a report can't create two issues; status pending/created/failed/unknown; a created row always has the issue ID, key, https URL and submission time |
| `capture_recordings` | The Instant Replay screen recording of a capture (migration 012): file name, `video/webm`, size, duration, width/height, codec, recorded from/until, processing status, `created_by`, `created_at` | References `captures` (deleted with it); **one recording per capture** (unique `capture_id`); file name unique; size > 0; duration 1 ms – 10 min; status `ready` |
| `schema_migrations` | Which migration files have been applied | A changed migration file is refused; add a new numbered file instead |

---

## Environment Configuration

Environment variables hold settings and secrets. They are kept **out of Git**.

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env     # optional
```

| Variable                  | Where    | Purpose                                                      |
|---------------------------|----------|--------------------------------------------------------------|
| `NODE_ENV`                | backend  | `development` or `production`                                |
| `PORT`                    | backend  | API port (default `5000`)                                    |
| `CORS_ORIGINS`            | backend  | Websites allowed to call the API (default: the dashboard)    |
| `ALLOW_EXTENSION_ORIGINS` | backend  | Allow Chrome extension pages to call the API (default `true`) |
| `DB_HOST` `DB_PORT` `DB_NAME` | backend | PostgreSQL server and database (default `localhost:5432/bugsnap_ai`) |
| `DB_USER` `DB_PASSWORD`   | backend  | Database login. **Secret**: only in `backend/.env`           |
| `DB_SSL`                  | backend  | `true` for cloud databases (default `false`)                 |
| `DB_POOL_MAX`, `DB_CONNECTION_TIMEOUT_MS` | backend | Connection pool size (10) and connect timeout (5000 ms) |
| `UPLOADS_DIR`             | backend  | Folder for screenshots (default `backend/uploads`)           |
| `MAX_SCREENSHOT_MB`       | backend  | Largest accepted screenshot (default `10`)                   |
| `DATA_DIR`                | backend  | Old Milestone 3-4 JSON files, read only by `db:import-files` |
| `GEMINI_API_KEY`          | backend  | Gemini API key. **Secret**: only in `backend/.env`          |
| `GEMINI_MODEL`            | backend  | Model name, **no default**. List yours with `npm run ai:models` |
| `GEMINI_TIMEOUT_MS`, `GEMINI_MAX_ATTEMPTS` | backend | Request timeout (60000 ms; **Gemini refuses values under 10000**) and attempts incl. the first (2; only 5xx errors are retried) |
| `GEMINI_SEND_SCREENSHOT`  | backend  | Also send the screenshot (default `false`: images can't be redacted) |
| `GEMINI_BASE_URL`         | backend  | Leave empty. Only for tests (fake Gemini server) or a proxy  |
| `JIRA_CLIENT_ID`          | backend  | Atlassian OAuth 2.0 app client ID (empty = Jira switched off) |
| `JIRA_CLIENT_SECRET`      | backend  | Atlassian OAuth 2.0 app secret. **Secret**: only in `backend/.env` |
| `JIRA_REDIRECT_URI`       | backend  | Callback URL registered in the Atlassian app (default `http://localhost:5000/api/jira/oauth/callback`) |
| `JIRA_TOKEN_ENCRYPTION_KEY` | backend | 32-byte key that encrypts the stored Jira tokens. **Secret**. Create one with `npm run jira:key`; keep it stable |
| `FRONTEND_URL`            | backend  | Dashboard URL the browser returns to after connecting Jira (default `http://localhost:5180`) |
| `JIRA_SITE_URL`           | backend  | Optional: which Jira site to use if the account can access several |
| `JIRA_SEVERITY_PRIORITY_MAP` | backend | Severity → Jira priority name (default `critical:Highest,high:High,medium:Medium,low:Low`) |
| `JIRA_CAPTURE_ID_FIELD`   | backend  | Optional custom field (e.g. `customfield_10050`) that receives the capture ID |
| `JIRA_TIMEOUT_MS`         | backend  | Jira request timeout (default `20000`) |
| `JIRA_AUTH_BASE_URL`, `JIRA_API_BASE_URL` | backend | Leave empty. Only for tests (fake Jira server) |
| `FLOWPILOT_API_URL`       | backend  | FlowPilot API (default `http://localhost:8001`)              |
| `FLOWPILOT_WEB_URL`       | backend  | FlowPilot web app, for links to work items (default `http://localhost:5173`) |
| `FLOWPILOT_EMAIL` `FLOWPILOT_PASSWORD` | backend | Sign-in of the "BugSnap AI Bot" FlowPilot account. **Secret**: only in `backend/.env`. The email must use a normal domain (FlowPilot rejects `.test`, `.local`, …) |
| `FLOWPILOT_PROJECT_KEY`   | backend  | Target project key (default `BUGSNAP`)                       |
| `FLOWPILOT_TIMEOUT_MS`, `FLOWPILOT_LOGIN_COOLDOWN_MS` | backend | Request timeout (15000) and the pause after FlowPilot rejects the sign-in (60000) |
| `MAX_RECORDING_MB`        | backend  | Largest accepted Instant Replay video upload (default `50`, at most `500`) |
| `RECORDING_RETENTION_DAYS` | backend | Delete screen recordings older than this many days; the bug itself is kept (default `0` = keep) |
| `VITE_API_BASE_URL`       | frontend | Backend URL used by the dashboard                            |
| `VITE_ENABLE_JIRA`        | frontend | `true` shows the hidden Atlassian Jira screens (default: hidden) |

> ⚠️ Never commit `.env` files, and never put secrets in `frontend/.env`.
> Anything prefixed `VITE_` is visible to everyone who opens the website.

All variables have safe defaults, so the project runs without a `.env` file.
The extension's URLs live in `chrome-extension/shared/config.js`.

---

## Running the Application

Open a terminal per server, in the project root:

| What | Command | URL |
|---|---|---|
| Database (once per computer start) | `npm run db:start` | localhost:5432 |
| Backend (needed to save captures) | `npm run dev:backend` | http://localhost:5000/api/health |
| Frontend dashboard | `npm run dev:frontend` | http://localhost:5180 |
| Test pages (optional, for trying the capture) | `npm run test-pages` | http://localhost:5500 |

> **Ports:** the BugSnap AI dashboard uses **5180** (it moved from 5173). Port **5173** belongs to the
> FlowPilot (FDETracker) web app and **8001** to the FlowPilot API, so both applications can run side by side.
> After this change, reload the extension in `chrome://extensions` so **Open Dashboard** opens port 5180.

---

## Loading the Chrome Extension

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `chrome-extension` folder.
3. Pin **BugSnap AI** from the puzzle-piece icon in the toolbar.

After changing extension files, click **↻ Reload** on the BugSnap AI card. Then **reload
any website tabs** you want to capture errors from (see Limitations below).

### Capturing a bug

1. Open the website with the bug, then click the **BugSnap AI** toolbar icon.
2. Click **Capture Bug**. BugSnap AI screenshots the visible part of the tab, collects
   the page's JavaScript errors, and opens the **Report Bug** form in a new tab.
3. Check **Captured Page Information** (read-only, filled in automatically from the original tab at
   the moment you clicked **Capture Bug**): page title, page URL, browser, operating system, capture
   date and time, and the screenshot size. Anything Chrome could not provide is shown as
   *Not available* with a note; nothing is guessed. If the page was closed, is no longer the visible
   tab, or changed while the screenshot was taken, nothing is captured and the popup explains why.
4. **Bug title**, **Description**, **Expected result** and **Actual result** start with suggestions built only
   from the captured evidence (page title and URL, time, browser/OS and the recorded JavaScript errors);
   each is marked *Suggested from the captured evidence*. Expected/Actual result are only suggested when
   JavaScript errors were recorded; otherwise they stay empty. Edit everything before saving (title and
   description are required). Unticking **Include JavaScript errors** also removes the errors from
   suggestions you have not edited.
   Untick **Include JavaScript errors** if you don't want them in the report.
5. Click **Capture and Save**. The evidence preview shows the saved screenshot, page,
   time, browser information, collected errors (Console tab) and the unique **capture ID**.

### API endpoints

| Method | URL | Purpose |
|---|---|---|
| GET  | `/api/health` | Backend and database status (`"status": "ok"` or `"degraded"`) |
| GET  | `/api/captures` | List all captures (lightweight summaries, newest first) |
| POST | `/api/captures` | Save a capture (JSON with a base64 screenshot). Returns `201` with the new capture |
| GET  | `/api/captures/:id` | Read a saved capture |
| PUT  | `/api/captures/:id` | Update `title`, `description`, `expectedResult`, `actualResult` and/or `module` (`null` = unassigned) (send only what changes). Evidence fields (page, screenshot, environment, errors, times) are read-only and rejected |
| DELETE | `/api/captures/:id` | Delete a capture and its screenshot. Returns `204` |
| GET  | `/api/captures/:id/screenshot` | The screenshot image |
| POST | `/api/captures/:id/recording` | Attach the Instant Replay video. Body: the raw WebM (`Content-Type: video/webm`), headers `X-Recording-Duration-Ms` (required if the file has no duration), optional `X-Recording-Started-At`, `X-Recording-Ended-At` (ISO 8601), `X-Recording-Width`, `X-Recording-Height`. Returns `201` with the recording metadata. Errors: `415` `RECORDING_TYPE_NOT_SUPPORTED`, `400` `RECORDING_EMPTY` or invalid headers, `413` `RECORDING_TOO_LARGE`, `422` `RECORDING_INVALID` (not a complete WebM video), `409` `RECORDING_EXISTS`, `404` unknown capture |
| GET  | `/api/captures/:id/recording` | The recording metadata (`404` if the bug has none): `id`, `captureId`, `mimeType`, `sizeBytes`, `durationMs`, `width`, `height`, `codec`, `recordedFrom`, `recordedUntil`, `processingStatus`, `createdBy`, `createdAt`, `url`, `downloadUrl`. Also included as `recording` (or `null`) in the capture returned by `GET`, `POST` and `PUT /api/captures[/:id]` |
| GET  | `/api/captures/:id/recording/video` | Streams the WebM video with HTTP Range support (seeking). `?download=1` downloads it as `bugsnap-recording-<capture id>.webm` |
| DELETE | `/api/captures/:id/recording` | Delete the recording (row and file). The bug is kept. Returns `204` |
| POST | `/api/captures/:id/analyze` | Run the AI analysis. Returns `201` with the new draft report and sets the capture to `analyzed` |
| GET  | `/api/captures/:id/report` | The newest report of a capture (`404` `REPORT_NOT_FOUND` if never analyzed): `report` = original AI draft, `review` = edited version (or `null`), `status`, `revision` |
| PUT  | `/api/captures/:id/report` | Save the reviewer's edits: `{ "revision": n, "report": { title, description, reproductionSteps, expectedResult, actualResult, severity, priority, observedEvidence, possibleCauses } }`. Status becomes `reviewed` |
| POST | `/api/captures/:id/report/approve` | Approve: `{ "confirm": true, "revision": n }`. Capture status becomes `approved` |
| POST | `/api/captures/:id/report/reopen` | Approved → reviewed (capture back to `analyzed`) |
| GET  | `/api/captures/:id/report/export.json` | Sanitized JSON download of the approved report |
| GET  | `/api/captures/:id/report/export.pdf` | Sanitized PDF download; add `?screenshot=true` to include the screenshot |
| GET  | `/api/jira/status` | Jira connection status: `not-configured` / `disconnected` / `connected` / `reauth-required`, site URL, account display name, granted access. Never tokens. `?verify=true` also checks the connection live |
| GET  | `/api/jira/oauth/connect` | **Browser navigation** (not fetch): starts OAuth and redirects to Atlassian. `?returnTo=/settings` or `/captures/<id>/jira` |
| GET  | `/api/jira/oauth/callback` | Atlassian redirects here; validates the state, exchanges the code, stores the encrypted tokens, redirects to the dashboard with `?jira=connected` or `?jira=error&reason=…` |
| POST | `/api/jira/disconnect` | `{ "confirm": true }`: deletes the stored connection and tokens |
| GET  | `/api/jira/projects` | Projects where the account can create issues (`?query=`, `?startAt=`) |
| GET  | `/api/jira/projects/:key/issue-types` | Issue types of the project (sub-tasks left out) |
| GET  | `/api/jira/projects/:key/issue-types/:id/fields` | Fields for that project + issue type: allowed priorities, required fields the user must fill, fields BugSnap AI can't fill (blocking), permissions, attachment settings |
| GET  | `/api/captures/:id/jira` | The prefilled Jira draft of the approved report (`draft: null` if not approved) and any Jira issue already created from it |
| GET  | `/api/captures/:id/reproductions` | The bug's reproduction attempts, newest first |
| POST | `/api/captures/:id/reproductions` | Record an attempt: `{ "outcome": "success"\|"failed"\|"in_progress"\|"inconclusive", "method": "manual"\|"automated", "attemptedBy", "attemptedAt", "notes" }` (synonyms such as `Reproduced` / `Not reproduced` are normalized). Returns `201` |
| PUT  | `/api/captures/:id/reproductions/:attemptId` | Change an attempt (only the fields sent) |
| DELETE | `/api/captures/:id/reproductions/:attemptId` | Delete an attempt recorded by mistake. Returns `204` |
| GET  | `/api/analytics/quality` | Quality Analytics (aggregates only): `?range=7d\|30d\|90d\|4w\|8w\|12w\|month\|all\|custom&from=&to=&tz=&project=&module=&severity=&status=&method=` |
| GET  | `/api/analytics/quality/export.csv` / `.pdf` | The same report as CSV or PDF, same parameters |
| GET  | `/api/analytics/modules` | Module names in use (module picker on a bug's page) |
| GET  | `/api/flowpilot/status` | FlowPilot checks: `not-configured` / `connected` / `needs-attention` / `error`, the account name and role, the target project, failed checks and extra permissions. Never the email, password or token |
| GET  | `/api/captures/:id/flowpilot[?optional=true]` | The FlowPilot draft of the approved report (`draft: null` if not approved) and any work item already created from it |
| POST | `/api/captures/:id/flowpilot` | Create the Bug work item: `{ "confirm": true, "revision", "title", "description", "priority": "LOW"\|"MEDIUM"\|"HIGH"\|"CRITICAL", "labels", "attachScreenshot" }`. Returns `201` with the work-item ID, key and URL |
| POST | `/api/captures/:id/jira` | (Hidden Jira edition) Create the Jira issue: `{ "confirm": true, "revision", "projectKey", "issueTypeId", "summary", "description", "priorityId", "labels", "attachScreenshot", "extraFields" }`. Returns `201` with the issue key and URL |

### Capture statuses

| Status | Meaning | Set by |
|---|---|---|
| `draft` | Evidence captured, not analyzed yet | Every new capture |
| `analyzed` | AI report generated, waiting for review | **Generate AI Report** |
| `approved` | Its report was approved by QA | **Approve Report** (back to `analyzed` on **Reopen for editing**) |

### Bug statuses in the dashboard

The dashboard shows **one status per bug**, worked out from the capture status and its **latest**
report (nothing extra is stored), so every bug is counted exactly once:

| Bug status | Meaning | Capture status / latest report |
|---|---|---|
| **New** | Captured, no AI report yet | `draft`, no report |
| **AI draft** | AI-generated report, not reviewed by QA yet | `analyzed`, report `draft` |
| **Reviewed** | Edited and saved by QA, waiting for final approval | `analyzed`, report `reviewed` |
| **Approved** | Approved by QA | `approved` |

**Pending Review** = AI draft + Reviewed. `GET /api/captures` returns each bug's latest report
status and severity (`report: { status, severity, version }`, or `null` before the first AI report).

### Dashboard

Open http://localhost:5180 (backend must be running). The sidebar has five items: **Dashboard**,
**All Bugs**, **Approved Reports**, **Settings** and **Help** (the badges are real counts).

- **Dashboard:** three cards (**Total Bugs**, **Pending Review**, **Approved Reports**; each opens
  its list), **How to Capture a Bug** (the five steps with the extension; the dashboard itself
  cannot capture a page), and the most recent bugs with **All / New / Pending review / Approved** filters.
- **All Bugs:** every bug with title (and website), status, severity and capture date. **Search**
  matches the title; the **All / New / AI draft / Reviewed / Approved** chips filter by status and
  are kept in the address (`/bugs?status=new`). Selecting a bug opens it.
- **Approved Reports:** only approved bugs, ready to export or create in FlowPilot.
- Old addresses still work: `/captures` → All Bugs, `/reports` → pending review, `/analysis` → New.
- **Bug details (one page):** the four workflow steps with the current one highlighted; the report
  column shows only the actions that fit the status (**Generate AI Report**; edit, **Save Changes**,
  **Approve Report**; **Export PDF/JSON** and **Create FlowPilot Bug**); the evidence column keeps
  the screenshot, the automatically captured page and browser details, what QA entered and the
  JavaScript errors visible. Old tab addresses (`/captures/<id>/analysis`, `/report`, `/export`,
  `/flowpilot`) open the page at the matching section.
- **Delete:** asks for confirmation (Escape or Cancel keeps the bug), then removes the capture,
  its report and its screenshot permanently.
- Loading, empty, no-results and error states (with **Try again**) are shown when relevant.

Error codes: `400` invalid input, `404` not found, `409` duplicate, `413` too large,
`503` database unavailable (same message for every database problem, so no setup details leak).
Errors use one format: `{ "error": { "message": "...", "details": [{ "field", "message" }] } }`.

### Quality Analytics

**Workspace → Quality Analytics** (`/quality-analytics`) is a manager-level view of the bugs in
BugSnap AI. Every number is calculated by PostgreSQL from the real data, in one request, from one
filtered set of bugs, so the cards, the charts and the exports always agree. Nothing is estimated
and no AI is used.

| Section | What it shows |
|---|---|
| KPI cards | Total bugs (with the change against the previous period of the same length), open bugs (not yet approved by QA), critical bugs, approved bugs, reproduction success, new bugs this week |
| Bugs by module | Horizontal bars, sorted; Top 5 / Top 10 / All; bugs without a module appear as **Unassigned**; unusually high modules are tagged **High** |
| Bugs by severity | Donut with the total in the centre; every severity plus **Not assessed** (no AI report yet) |
| Bug status distribution | New → AI draft → Reviewed → Approved |
| Bug reproduction success | Gauge, with successful, failed and completed attempts (the denominator), and the separate bug-level figure |
| Weekly bug trend | Bugs created and bugs approved per ISO week (Monday–Sunday), weeks with zero included |
| Quality insights | Deterministic observations and recommendations calculated from the numbers above |

**Filters**: date range (last 7/30/90 days, last 4/8/12 weeks, this month, all time, custom), project,
module, severity, status and reproduction method. They apply when you press **Apply filters**, live
in the address (links and Back/Forward work), and every chart and card uses them. Dates and weeks
are in your browser's timezone. **Export CSV** / **Export PDF** download exactly what is shown.

**Drill-down**: select a bar, segment, legend entry, week or card to open **All Bugs** filtered to
exactly those bugs (same rules as the dashboard), with **Back to Quality Analytics**.

**Definitions** (also under "How these numbers are calculated" on the page):

- **Project** = the website (host) the bug was captured on. BugSnap AI has no project records.
- **Module** = assigned by QA on the bug's page (**Module and reproduction**). Never guessed.
- **Open** = not approved yet. BugSnap AI does not track fixes, so "Approved" (the report was
  approved by QA) is the end of its workflow; approvals per week use the real approval time.
- **Reproduction success rate** (attempt level) = successful ÷ (successful + failed) attempts made in
  the period. *In progress* and *inconclusive* attempts are excluded, not counted as failures. With
  no completed attempt the page says "No reproduction attempts recorded" (never 0% or 100%).
- **Unique bugs reproduced** (bug level) = bugs with at least one successful attempt ÷ bugs with at
  least one completed attempt. A different metric, shown separately.

Reproduction attempts are recorded on a bug's page. Bugs captured before this feature have no
attempts; none are invented, so the rate starts empty until attempts are recorded.

### AI analysis (Gemini)

**Setup:** add `GEMINI_API_KEY` to `backend/.env`, run `npm run ai:models`, put one of the listed
names in `GEMINI_MODEL`, then restart the backend. `/api/health` then shows `"ai": { "configured": true }`.

**Use:** open a bug and click **Generate AI Report**. The draft report has a title, summary,
evidence sufficiency, observed facts (each tied to its evidence source), possible causes (marked as
unconfirmed hypotheses), reproduction steps, expected/actual result, suggested severity with its
reason, and missing information. AI output is labelled **AI suggestion** on the page.
**Regenerate AI Report** saves a new version (older versions are kept); it waits while there are
unsaved edits. A generated report is always a draft: it is never approved automatically.

**What is sent:** title, description, expected/actual result, page URL and title, capture time,
browser/OS/language/timezone/screen sizes, and up to 30 JavaScript errors (stacks trimmed).
**Not sent:** the full user agent, file names, IDs and, unless `GEMINI_SEND_SCREENSHOT=true`,
the screenshot.

**Safeguards:**
- Before sending, secrets and personal data are replaced by labels such as `[REDACTED_TOKEN]`:
  JWTs, bearer tokens, API keys, private keys, URL credentials, `password=`/`token=`-style values,
  emails and card numbers. The counts are saved with the report.
- Captures with too little evidence are refused (`422`) and nothing is sent.
- The AI's answer is checked field by field before saving. Observed facts citing evidence that
  wasn't sent are dropped. An invalid answer saves nothing.
- Only one analysis per capture runs at a time (`409` otherwise).
- The API key, evidence and AI output are never logged.

**AI error codes** (`error.code`): `AI_NOT_CONFIGURED` 503, `AI_INSUFFICIENT_EVIDENCE` 422,
`AI_ANALYSIS_IN_PROGRESS` 409, `AI_RATE_LIMITED` 429 (with `Retry-After`), `AI_TIMEOUT` 504;
`AI_UNAVAILABLE`, `AI_AUTH_FAILED`, `AI_MODEL_NOT_FOUND`, `AI_REQUEST_REJECTED`, `AI_BLOCKED`,
`AI_INVALID_RESPONSE` 502.

> The report is an AI-generated **draft**. Check it against the evidence before using it.

### Report review, approval and export (Milestone 7)

All on the bug's page: the report column (step 3), then **Export or Create FlowPilot Bug** (step 4).

**Report lifecycle**

| Report status | Meaning | Set by |
|---|---|---|
| `draft` | AI-generated, not reviewed yet | **Generate AI Report** |
| `reviewed` | Edited and saved by a QA engineer | **Save Changes** |
| `approved` | Explicitly approved; read-only; can be exported | **Approve Report** + confirmation |

**Reopen for editing** moves an approved report back to `reviewed` (the capture goes back to
`analyzed`). Re-analyzing a `reviewed` report starts a new AI draft version; an `approved` report
must be reopened first.

**Editing:** bug title, description, reproduction steps (add, remove, reorder), expected
and actual result, severity, priority (chosen by the reviewer, never by the AI), observed evidence
(each with its source; facts you add are tagged *Reviewer*) and possible causes. Unsaved edits are
flagged in the page header and the browser warns before closing the tab.

- **Saving** needs a title; lengths and choices are checked. Cleared list rows are dropped.
- **Approving** needs a saved review with title, description, at least one step, expected and actual
  result, severity, priority and at least one observed evidence item. A checklist shows what is
  missing, the button stays disabled, and the API refuses incomplete reports (`422 REPORT_INCOMPLETE`).
- Approval must be confirmed in a dialog; the API requires `"confirm": true`.
- Every change sends the report `revision` it was based on. If the report changed in the meantime
  (e.g. another tab), the API answers `409 REPORT_CONFLICT` and nothing is overwritten.

**Traceability:** edits are saved in `reports.review`; the original AI draft (`reports.content`) and
how it was made (`analysis_meta`, model, version) can never change. A database trigger refuses it.
The captured evidence (screenshot, page, environment, JavaScript errors, tester's description) is
never changed by reviewing or approving.

**Export:** only approved reports. **Export PDF** (optionally with the screenshot) and
**Export JSON** download `bugsnap-report-<capture>-v<version>.pdf|.json` and show a confirmation.
Both are built from one sanitized document, so they always match. The JSON contains the report,
the evidence (page, environment, JavaScript errors, the tester's original text), traceability (AI
model, prompt version, which fields the reviewer changed) and what was redacted. With Jira enabled,
**Send to Jira** appears in the same step (see *Jira integration* below).

**Sanitizing exports:** all text (report, page URL/title, JavaScript errors, tester's description)
goes through the same redaction as the AI evidence: passwords, tokens, API keys, private keys, URL
logins, email addresses and card numbers become `[REDACTED…]` labels. Screenshot file names, the full
user agent and AI token usage are left out. The stored report keeps what you typed; only exports
are redacted.

> ⚠️ Screenshots are images and **cannot be redacted**. They are only added to the PDF when you tick
> **Include screenshot**: check the image first.

PDF limitation: the built-in PDF fonts cover Western European characters only; other characters
(e.g. Chinese, Tamil, emoji) print as `?`. The JSON export keeps them exactly.

**Report error codes** (`error.code`): `REPORT_NOT_FOUND` 404, `VALIDATION_FAILED` 400,
`APPROVAL_NOT_CONFIRMED` 400, `REPORT_INCOMPLETE` 422, `REPORT_CONFLICT` 409, `REPORT_APPROVED` 409
(approved reports are read-only), `REPORT_NOT_APPROVED` 409 (export or reopen of a report that is
not approved).

### FlowPilot integration (Milestone 9)

BugSnap AI sends approved reports to the team's **FlowPilot (FDETracker)** application, Vani branch:

1. QA captures a bug, Gemini drafts the report, QA reviews and **approves** it.
2. In step 4 of the bug's page (**Export or Create FlowPilot Bug**), QA reviews the prefilled Bug and
   clicks **Create FlowPilot Bug**, then confirms.
3. BugSnap AI creates a **Bug** work item in the **BugSnap AI** project (key `BUGSNAP`) and shows its
   key (e.g. `BUGSNAP-12`), its link and an **Open in FlowPilot** button. Both are saved with the report.

**Ports:** FlowPilot API **8001**, FlowPilot web app **5173**, BugSnap AI dashboard **5180**,
BugSnap AI backend **5000**.

**How BugSnap AI signs in.** FlowPilot has no API keys; its API signs users in with an email and
password and returns a 30-minute access token (no refresh token). BugSnap AI therefore uses a
dedicated FlowPilot account, **BugSnap AI Bot**:
- its email and password are only in `backend/.env` (never in the dashboard, the extension or a response);
- the access token lives only in the backend's memory; BugSnap AI signs in again shortly before it
  expires, and once more after a `401`;
- after FlowPilot rejects the sign-in, BugSnap AI waits a minute before trying again.

**Least privilege.** The account needs exactly three FlowPilot permissions, and must **own** the
target project (FlowPilot only lets a project's owner create work items and attachments in it):

| Permission | Why |
|---|---|
| `projects:view` | find the BugSnap AI project |
| `work_items:view` | check for an existing work item before retrying |
| `work_items:create` | create Bug work items and upload the screenshot |

Settings → **FlowPilot integration** (and `npm run flowpilot:check`) show the account, its role, the
project and whether each check passes, and warn when the account has *more* permissions than this.
`npm run test:flowpilot-contract` proves this setup against a real FlowPilot (Vani branch) on a
temporary database: role, ownership, Bug + screenshot, duplicate refusal, and that the bot can't
create projects, edit work items or read users.

**One-time setup** (FlowPilot runs on the isolated `flowpilot-bugsnap.db` database):

1. Start FlowPilot (PowerShell; this never changes `jira.db` or other FlowPilot databases):
   ```powershell
   # Terminal A — FlowPilot API on 8001 with the integration database
   Set-Location C:\Users\vani.M\Flowpilot\FDETracker-Vani\backend
   $env:DATABASE_URL = "sqlite:///C:/Users/vani.M/Flowpilot/FDETracker-Vani/backend/flowpilot-bugsnap.db"
   $env:JWT_SECRET_KEY = C:\Users\vani.M\Flowpilot\.venv-bugsnap-integration\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(48))"
   C:\Users\vani.M\Flowpilot\.venv-bugsnap-integration\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8001

   # Terminal B — FlowPilot web app on 5173, talking to 8001
   Set-Location C:\Users\vani.M\Flowpilot\FDETracker-Vani\frontend
   $env:FLOWPILOT_API_PORT = "8001"
   npm.cmd run dev
   ```
2. In FlowPilot (http://localhost:5173), **register your own account first**: the first account of a
   new database becomes the **Administrator**.
3. As the administrator, in FlowPilot's Settings:
   1. **Permissions / Roles:** create the role **BugSnap Integration** with only `projects:view`,
      `work_items:view` and `work_items:create`.
   2. **Users & Roles:** create the user **BugSnap AI Bot** with an email address and a strong password
      of your choice and the **BugSnap Integration** role. Use a normal email domain (not `.test`/`.local`).
   3. **General:** set **Default project owner** to **BugSnap AI Bot**.
   4. **Projects:** create **BugSnap AI** with key **BUGSNAP** (it is now owned by the bot). You can then
      reset the default project owner.
4. Put the bot's sign-in in `backend/.env` (the other `FLOWPILOT_*` settings already default to the
   ports above):
   ```
   FLOWPILOT_EMAIL=<the bot's email>
   FLOWPILOT_PASSWORD=<the bot's password>
   ```
5. Restart the BugSnap AI backend, then run `npm run flowpilot:check` or open Settings → FlowPilot
   integration: all three checks should pass ("Connected").

**Field mapping**

| BugSnap AI (approved report) | FlowPilot work item |
|---|---|
| — | `type: BUG`, `status: TODO`, project BUGSNAP |
| Bug title | `title` (max 200) |
| Description, reproduction steps, expected/actual result, observed evidence, AI possible causes (a **separate** section marked "AI-generated hypotheses, not confirmed"), JavaScript errors, environment, capture ID, report version, severity | `description`, plain text with underlined section headings (FlowPilot shows line breaks); max 10,000 characters, shortened with a note pointing to BugSnap AI |
| **QA reviewer's priority** (Highest / High / Medium / Low / Lowest) | `priority`: CRITICAL / HIGH / MEDIUM / LOW / LOW, **editable before sending** |
| Severity | label `severity-<level>` (and a line in the description) |
| — | labels `bugsnap-ai` (editable) and a fixed tracking label `bugsnap-<report id>` |
| Screenshot | attachment (PNG/JPEG, checked to be a real image, max 10 MB — FlowPilot's limit) |

The text comes from the same **sanitized** document as the PDF/JSON exports, so passwords, tokens,
keys, emails and card numbers are already `[REDACTED…]`. Nothing is invented.

**Safety**
- Only QA-**approved** reports, at the revision the user reviewed; the API requires `"confirm": true`.
- One FlowPilot work item per report version (`flowpilot_submissions.report_id` is unique); a second
  send answers `409 FLOWPILOT_ALREADY_SUBMITTED`, simultaneous sends create exactly one Bug.
- No clear answer from FlowPilot (timeout, network, 5xx) → marked *unknown*; the retry first looks for
  the tracking label in the project and links the Bug it finds instead of creating a second one.
- A failed screenshot upload never removes the Bug; the result says why it wasn't attached.
- Before sending, BugSnap AI re-checks the account's **current** permissions (`/api/auth/me`) and that the
  project exists, is active and is owned by the account.
- Logs contain method, path and HTTP status only; FlowPilot error messages are redacted before display.

**FlowPilot error codes** (`error.code`): `FLOWPILOT_NOT_CONFIGURED` 503, `FLOWPILOT_NOT_READY` 409 (failed
checks listed in `details`), `FLOWPILOT_AUTH_FAILED` 502, `FLOWPILOT_PERMISSION_DENIED` 403,
`FLOWPILOT_NOT_FOUND` 404, `FLOWPILOT_CONFLICT` 409, `FLOWPILOT_REJECTED` 422 (FlowPilot's field messages),
`FLOWPILOT_RATE_LIMITED` 429, `FLOWPILOT_TIMEOUT` 504, `FLOWPILOT_UNAVAILABLE` / `FLOWPILOT_INVALID_RESPONSE`
502, `FLOWPILOT_RESULT_UNKNOWN` (retry is safe), `FLOWPILOT_ALREADY_SUBMITTED` 409,
`FLOWPILOT_SUBMISSION_IN_PROGRESS` 409, `FLOWPILOT_NOT_CONFIRMED` 400.

#### Manual FlowPilot integration test

| # | Step | Expected |
|---|---|---|
| 1 | Complete the one-time setup; `npm run flowpilot:check` | Three OK lines and "Ready" |
| 2 | BugSnap AI → Settings | FlowPilot: *Connected*, BugSnap AI Bot (role BugSnap Integration), BugSnap AI (BUGSNAP), no warnings; no email or password on the page |
| 3 | Capture a bug, analyze, review (choose priority **Highest**), approve | Report *Approved* |
| 4 | Open the approved bug → step 4 **Create FlowPilot Bug** form | Form: project BugSnap AI (BUGSNAP), type Bug, priority **Critical** ("Chosen by the QA reviewer: Highest"), description sections, labels |
| 5 | Change the priority to **High**, click **Create FlowPilot Bug** → **Cancel** | Nothing created in FlowPilot |
| 6 | Again → **Create Bug** | *Bug created in FlowPilot*, key `BUGSNAP-1`, URL, screenshot attached; **Open in FlowPilot** opens the work item |
| 7 | Check the work item in FlowPilot | Type Bug, priority High, description with separate evidence and AI-hypothesis sections and the capture ID; labels; the PNG attachment |
| 8 | Reload the bug page in BugSnap AI | The result is still shown, no form |
| 9 | Stop the FlowPilot API, open another approved bug | "FlowPilot is not reachable … Is it running?" |
| 10 | In FlowPilot, change the bot's password; in BugSnap AI, Settings → Check again | *Not connected*: "FlowPilot rejected the BugSnap AI account" |
| 11 | In FlowPilot, remove `work_items:create` from the role; Check again | *Needs attention*, the missing permission is named; creating a Bug is refused |
| 12 | Restore the password/permission in FlowPilot and `backend/.env`; Check again | *Connected* |

**Limitations:** BugSnap AI has no user accounts, so every Bug is created by "BugSnap AI Bot" (the
BugSnap AI report and capture ID are in the description). One work item per report version; later
edits are not synced. FlowPilot's own data (status, comments) is not read back.

### AI QA Agent

The **AI QA Agent** section of the sidebar was built in six phases. **Phase 1** records the features the
agent will test and works out what their code changes affect. **Phase 2** analyses their requirements with AI
and designs test cases for people to review. **Phase 3** turns approved test cases into Playwright tests and
runs them for real against an isolated copy of BugSnap. **Phase 4** analyses failures with AI and turns
them into BugSnap bugs. **Phase 5** adds execution reports, execution history with build comparison, and a
quality dashboard. **Phase 6** coordinates everything as one agent run (Live Execution Monitor), adds Defect
Analysis, read-only Agent Settings and Playwright traces for failed tests. The architecture, acceptance
criteria and limitations are in [docs/QA_AGENT.md](docs/QA_AGENT.md).

**New Features → New Feature:** choose where the feature comes from:

| Source | What is read |
|---|---|
| Enter by hand | Nothing: you write the requirements, user stories and acceptance criteria |
| Git commit | The files one commit changed (`git diff-tree`) |
| Branch comparison | Everything the compare branch changed since it split from the base branch (`base...head`, like a pull request) |
| Uncommitted changes | Staged, unstaged and new files (`git status`) |
| List of files | Paths you name; each must be a file git tracks |

**Detect changes** previews, without saving anything: the changed files, **impacted modules** (changed ones,
plus modules that import changed code), **related APIs** (Express routes whose route or controller file imports
changed code), affected **dashboard pages**, **existing regression tests** (tests that import affected code,
call an affected API or open an affected page), and an estimated **risk level with its reasons**. When you save,
the backend runs the detection again itself; detected facts are never accepted from the browser.

Changed code does not say what the feature *should* do, so the agent lists **missing requirements** (no
description, no acceptance criteria, APIs affected but no API behaviour described, …) for review instead of
guessing. Acceptance criteria are numbered `AC-1`, `AC-2`, … so later test cases can be traced to them.
A risk level you choose replaces the estimate; both are kept.

**Safety:** git runs without a shell, with fixed read-only commands. Branch names and commit IDs are checked
against a strict pattern and resolved to a commit SHA first, so they can never become git options. File paths
must stay inside the repository, and files git ignores (such as `backend/.env`) are refused.

**Settings** (`backend/.env`): `QA_AGENT_REPO_DIR` (default: this repository), `QA_AGENT_GIT_TIMEOUT_MS`, and
`QA_AGENT_AI_TIMEOUT_MS` (default 300000: how long one QA Agent AI call may take; a full test design is a long
answer, so it gets more time than a bug analysis's `GEMINI_TIMEOUT_MS`).
Database: migration `006_add_qa_features.sql` adds the `qa_features` table (feature IDs `FEAT-001`, …);
no existing table changes.

| Endpoint | What it does |
|---|---|
| `GET /api/qa-agent/overview` | Feature counts, recent features, repository status |
| `GET /api/qa-agent/repository` | Branches, recent commits, uncommitted change count |
| `POST /api/qa-agent/features/detect` | Preview what a commit / branch comparison / files affect (saves nothing) |
| `GET /api/qa-agent/features` · `POST /api/qa-agent/features` | List · create (`detection` optional) |
| `GET` · `PUT` · `DELETE /api/qa-agent/features/:id` | Read · edit requirements and risk · delete |
| `POST /api/qa-agent/features/:id/redetect` | Detect the changes again from the stored git input |

#### Phase 2: requirement analysis and test cases

**Generate Test Cases:** pick a feature and (optionally) give the AI guidance. A feature needs a description,
requirements or acceptance criteria; changed code alone is not enough, and nothing is sent without them. Gemini
returns a **requirement analysis** (business, validation, API and UI rules, open questions, edge cases),
**test scenarios** (functional, negative, boundary, UI/API validation, integration, regression, security,
accessibility, error handling) and **test cases** with ID (`TC_<MODULE>_001`), preconditions, fake test data,
steps, expected result, priority, severity, UI/API/integration type, smoke/regression tags, automation
feasibility (with a reason when manual), requirement references and a destructive flag.

**Every answer is checked, never trusted:** a wrong structure rejects the whole answer and saves nothing (the run
is recorded as failed). References to requirements that do not exist (`AC-9`) are removed and the case is
flagged **Needs review**; so are untraceable cases, scenarios the AI was unsure about, and every case of a
feature without acceptance criteria. Near-duplicates (same title, or ≥ 80 % the same words) of existing cases
are skipped and listed. Only requirements, file paths, module names, API routes and existing test titles are
sent, never file contents, and they are redacted like bug evidence. Repository data sits between data markers
the AI is told never to take instructions from.

**Test Case Repository:** filter by feature, status, priority, type and scenario, or show only cases that need
review. Select cases to **approve**, **regenerate** (drafts of one feature, up to 20, with guidance; IDs stay)
or **delete drafts**. Approved cases cannot be regenerated or deleted (reopen first), and a feature with
approved cases cannot be deleted. Editing checks the version you edited (no lost updates) and returns an
approved case to draft. The AI's original answer is kept with each case. **CSV** and **Excel** exports contain
exactly the filtered cases; cells that look like formulas are neutralised.

Database: migration `007_add_qa_test_cases.sql` adds `qa_generation_runs` and `qa_test_cases`; no existing
table changes.

| Endpoint | What it does |
|---|---|
| `POST /api/qa-agent/features/:id/generate` | Analyse requirements and generate draft test cases (`{ instructions? }`) |
| `GET /api/qa-agent/features/:id/analysis` | Latest requirement analysis and the generation history |
| `GET /api/qa-agent/test-cases` | List (`featureId`, `status`, `priority`, `testType`, `scenarioType`, `review=true`) |
| `GET /api/qa-agent/test-cases/export.csv` · `export.xlsx` | Export with the same filters |
| `GET` · `PUT` · `DELETE /api/qa-agent/test-cases/:id` | Read · edit (send `version`) · delete a draft |
| `POST /api/qa-agent/test-cases/approve` · `regenerate` · `delete` | Bulk actions (`{ ids }`) |
| `POST /api/qa-agent/test-cases/:id/reopen` | Approved → draft |

#### Phase 3: automation and real test runs

**Automation:** select approved test cases (one feature at a time) and choose **Generate automation**. The agent
starts its **QA instance**, reads the accessibility tree (roles, names, labels) of the relevant pages, and asks
Gemini for a **step plan** per test case: open a page, click / fill / select / check an element found by its
role, label, text or test id, check what is visible or written, call an `/api/` endpoint and check its status
and body. **The AI never writes code.** BugSnap validates every step (only known actions, ARIA roles and keys;
pages are paths on the QA instance, API calls are `/api/` paths; no other hosts), compiles the plan into a
Playwright TypeScript file in which every AI value is only a string literal, and checks Playwright can load it.
Plans that fail a check are saved as **Failed validation** with the reasons; tests the steps cannot express
are **Not automatable**. The compiled `.spec.ts` can be viewed and downloaded on the test case page.

**Runs** (Automation → select → **Run**): only approved test cases whose validated script was made from their
**current version** can run (editing a test case makes its script out of date). Destructive test cases, and
plans that change data through the API, must be **approved for each run**. One run at a time. The QA
database is emptied, then Playwright runs headless Chromium (`QA_AGENT_MAX_WORKERS` in parallel, per-test and
whole-run time limits) and the run page updates live. Every result is exactly what Playwright reported:
status, duration, each step, the step that failed, the error, and a full-page **screenshot at the moment of
failure with password and `data-sensitive` fields masked**. Tests that did not report are errors, never
passes. Runs can be cancelled.

**The QA instance** is a second BugSnap (backend on `QA_AGENT_ENV_BACKEND_PORT`, a fresh dashboard build on
`QA_AGENT_ENV_FRONTEND_PORT`) with its own database `QA_AGENT_ENV_DB` (must contain `_qa_run`; created by
`npm run db:setup`). It has **no AI key, Jira or FlowPilot credentials**, so tests cannot cost money or reach
external systems, and **your real data is never a target**. Its programs get a minimal environment (no secrets),
run without a shell, stop with the backend (even if it is killed) and after `QA_AGENT_ENV_IDLE_STOP_MS` idle.
Traces and videos are off (they could show unmasked data).

Database: migration `008_add_qa_automation.sql` adds `qa_automation_scripts`, `qa_execution_runs` and
`qa_execution_results`; no existing table changes. Run folders and screenshots: `backend/.qa-agent/` (git-ignored).

| Endpoint | What it does |
|---|---|
| `GET /api/qa-agent/environment` · `POST …/environment/start` · `…/stop` | QA instance state, start, stop |
| `GET /api/qa-agent/automation` | Approved test cases with automation state and last result (`featureId`) |
| `POST /api/qa-agent/automation/generate` | Step plans → validated Playwright tests (`{ ids }`, one feature) |
| `GET /api/qa-agent/test-cases/:id/automation` · `…/automation/script.ts` | Script, plan and readiness · download |
| `GET` · `POST /api/qa-agent/runs` | List · start (`{ testCaseIds, approveDestructive, executedBy }`, 202) |
| `GET /api/qa-agent/runs/:id` · `POST …/cancel` · `GET …/log` | Run with results · cancel · runner output |
| `GET /api/qa-agent/runs/:id/results/:resultId/artifacts/:n` | Masked failure screenshot |

#### Phase 4: failure analysis and defects

**Evidence:** when a test fails, the compiled test also records the page URL and title, uncaught page errors,
console errors, failed requests and HTTP responses ≥ 400 (at most 50 of each, redacted). The run page shows
them under each failed result.

**Signals:** BugSnap works out facts from each failure itself, without AI: timeout, element not found,
ambiguous element, text or URL mismatch, unexpected API status, failed setup step, page/console/server
errors, network failures, and the history of the same test case version (passed in another run → possibly
flaky; failed at the same step before → consistent). Each signal says which classification it points to.

**Analyse failure** (per failed result, on request): Gemini receives the redacted test case, failed step,
error, browser evidence, history and signals as untrusted data and classifies the failure as *product defect,
test issue, test data problem, environment problem, flaky* or *unknown*, with confidence, evidence, possible
causes and a recommended next step. The answer is validated: facts that cite evidence which was not provided
(for example the console when no console errors were recorded, or the screenshot when none was sent) are
removed, and confidence drops to *low* when the classification contradicts every signal or no fact is left.
Invalid answers save nothing. The screenshot is sent only when `GEMINI_SEND_SCREENSHOT=true`.

**Create BugSnap bug** (on request): turns the failure into a normal **draft capture** (title, description
with run, feature, test case, failed step, error, reproduction steps and the analysis; expected and actual
result; page URL; browser errors; the masked screenshot) that goes through the usual analyse / review /
approve / export flow. If the analysis says it is *not* a product defect, a person must confirm. The same
failure (same test case, failed step and error, numbers ignored) in a later run is **linked to the existing
bug** instead of creating a duplicate. **Re-run failed tests** on the run page starts a new run of just the
failed test cases (destructive ones still need approval).

Database: migration `009_add_qa_failure_analysis.sql` adds evidence columns to `qa_execution_results` and
the tables `qa_failure_analyses` and `qa_defects` (a defect is removed with its capture).

| Endpoint | What it does |
|---|---|
| `POST /api/qa-agent/runs/:id/results/:resultId/analysis` | AI failure analysis of a failed result |
| `POST /api/qa-agent/runs/:id/results/:resultId/defect` | Create (201) or link (200) a BugSnap bug (`{ override }`) |

#### Phase 5: execution reports, history and the quality dashboard

**What a run records:** when a run starts, the **build** (backend version, git commit, branch and number of
uncommitted changes), the **scope** (the features in the run, their acceptance criteria and test case counts)
and a **test suite** name; each result keeps the test case's feature, type, priority, expected result and
requirement references as they were. Reports therefore stay true when test cases change later. Runs from
before phase 5 show "Not recorded" for these.

**Execution report** (run page → *Execution report*; *Execution Reports* in the sidebar): built only from the
run's stored results, analyses and bugs — **no AI**. All 16 sections of the specification: executive summary,
feature information, coverage, execution summary, passed / failed / skipped / blocked-and-not-run cases,
defect summary, severity distribution, failure analysis, automation details, environment, risks and
limitations, recommendations and the final assessment (*Passed*, *Passed with risks*, *Not ready*,
*Inconclusive*), each produced by a fixed rule from the numbers. Downloads: **PDF, Excel, HTML** (self-contained,
no scripts) and **JSON**; sensitive values are masked in all of them.

| Measure | Formula |
|---|---|
| Total | Passed + Failed + Skipped + Blocked + Not run + In progress |
| Executed | Passed + Failed |
| Pass % / Fail % | Passed / Executed × 100 · Failed / Executed × 100 |
| Execution coverage | Executed / Total × 100 |
| Automation coverage | Automated (validated, current version) / approved test cases of the features in scope |
| Requirement coverage | Acceptance criteria referenced by executed tests / acceptance criteria in scope |

Percentages with a zero denominator are **N/A**. Mapping: Playwright *failed* and *timed out* → Failed;
*error* (the test could not run) → Not run, also counted as an infrastructure error; no result yet → In
progress while the run is active. **Blocked is always 0**: the agent refuses to start test cases that are
not ready. **Traces** (phase 6) are recorded for failed tests only and the report says they are not masked;
runs before phase 6, or with `QA_AGENT_TRACES=off`, say "not recorded". Defect severity and priority come from the bug's reviewed BugSnap report ("not assessed"
until then).

**Execution History:** every run (filter by feature) with its build, results and pass %. Results are never
changed after a run finishes. Select two runs → **compare** (newer vs older): newly failing tests, possible
regressions (same test case version went from passing to failing), fixed tests, persistent failures, new
bugs, test cases changed, added or removed, and the change in pass %, execution, requirement and automation
coverage. Each report also compares itself with the previous finished run of the same test cases.

**Quality dashboard** (AI QA Agent → Overview): features tested, test cases, automated and manual, passed /
failed / skipped / blocked tests (the latest result of each automated test case), pass rate, automation
coverage, active and critical defects; charts for the execution trend, pass/fail distribution, automation
coverage, feature-wise coverage, defect severity and build comparison. Every chart has a hover/focus readout
and a table view. *Active defects* are the BugSnap bugs created from QA failures that still exist (BugSnap
bugs have no "closed" state).

Database: migration `010_add_qa_run_history.sql` adds `build`, `scope` and `test_suite` to
`qa_execution_runs` and `test_case` to `qa_execution_results`; no data changes.

| Endpoint | What it does |
|---|---|
| `GET /api/qa-agent/runs/:id/report` | Report and comparison with the previous run |
| `GET /api/qa-agent/runs/:id/report.pdf` · `.xlsx` · `.html` · `.json` | Download the report (finished runs) |
| `GET /api/qa-agent/runs/:id/compare?with=<runId>` | Compare two runs (default: the previous run of the same tests) |
| `GET /api/qa-agent/history?featureId=` | All runs with build and summary |
| `GET /api/qa-agent/dashboard` | Dashboard widgets and chart data |

#### Phase 6: the coordinated agent, live monitor, defect analysis and settings

**Live Execution Monitor** (sidebar): choose a feature and **Start the agent**. One *agent run* (`AGENT-n`)
goes through twelve stages, each shown live with its real outcome:

| # | Stage | What happens |
|---|---|---|
| 1 | Analyse the feature | Risk, criteria, changed files; stops if the requirements are insufficient |
| 2 | Generate test cases | Scenarios and test cases with AI, only if the feature has none (or "Generate more") |
| 3 | Approve test cases | **Waits** while drafts exist: approve them in the repository, then *Continue* |
| 4 | Generate automation | Step plans for approved cases without a current script (AI never writes code) |
| 5 | Validate automation | Only validated scripts of the current test case version can run |
| 6 | Approve destructive tests | **Waits** for each data-changing test; unapproved ones are left out |
| 7 | Execute | A real run on the isolated QA instance, with live per-test progress |
| 8 | Collect evidence | Counts the masked screenshots, traces, browser errors and failed requests stored |
| 9 | Analyse failures | AI analysis of up to 10 failures (can be switched off) |
| 10 | Prepare defects | Lists the bugs to create, already reported failures and non-defects — **never creates bugs** |
| 11 | Execution report | The phase 5 report and its verdict |
| 12 | Store history | The run is in Execution History and the dashboard |

**Cancel** stops the agent (and its test run) at any stage. A failed stage can be **retried**; an agent run
left working when the backend stopped is shown as **Interrupted** and can be **resumed** from that stage (a
test run that already produced results is not repeated). One agent run works at a time, and one per feature
can be open. Test generation now also receives the feature's **earlier results and reported bugs**, marked
as unverified history (prompt `qa-test-cases-v2`).

**Defect Analysis** (sidebar): every recent failure across runs with its classification, confidence and BugSnap
bug; filter by classification or "not analysed". **Agent Settings** (sidebar): the configuration the agent
really uses, **read-only** (change `backend/.env` and restart). No keys or passwords are shown.

**Traces:** `QA_AGENT_TRACES=on-failure` (default) keeps a Playwright trace for failed tests only; download it
from the failed result and open it with `npx playwright show-trace`. Traces are **not masked** (they contain
only the QA instance's test data); `QA_AGENT_TRACES=off` switches them off.

Database: migration `011_add_qa_agent_jobs.sql` adds `qa_agent_jobs`; no data changes.

| Endpoint | What it does |
|---|---|
| `POST /api/qa-agent/agent/jobs` | Start an agent run `{ featureId, executedBy?, generate?: "if-none" or "always", analyseFailures? }` → 202 |
| `GET /api/qa-agent/agent/jobs` · `/agent/jobs/:id` | Agent runs with their stages |
| `POST /api/qa-agent/agent/jobs/:id/continue` | After an approval `{ approveDestructive?: [testCaseId] }` |
| `POST /api/qa-agent/agent/jobs/:id/retry` · `/cancel` | Retry / resume, or cancel |
| `GET /api/qa-agent/failures?classification=` | Failures with analysis and bug |
| `GET /api/qa-agent/settings` | Read-only agent configuration |

#### Automatic runs after each git commit

`npm run qa:hook:install` adds a step to this clone's `.git/hooks/post-commit`. Other hook commands are kept;
`npm run qa:hook:uninstall` removes only this step. After each commit, the step sends the commit ID to the
backend and returns. It waits at most 3 s, never fails the commit, and is skipped during a rebase, merge or
cherry-pick, or with `BUGSNAP_SKIP_QA=1`.

The backend then works through the commit in the background, one commit at a time:

1. It analyses the commit and saves it as a feature.
2. It finds the features that share a changed file, module, API route or UI page with the commit.
3. It runs their test cases that are **approved, automated and validated, and that change no data**, on the
   isolated QA instance.
4. If the commit message has an `Acceptance:` section (one item per line), those items become the feature's
   acceptance criteria, and the agent is started for it. It generates **draft** test cases and waits for
   you. After you approve them and press *Continue* in the Live Execution Monitor, it automates, runs and
   reports them like any agent run.

```
feat: export bugs as CSV

Adds an export button to the Bugs page.

Acceptance:
- The Bugs page has an "Export CSV" button
- The file has one row per bug with its ID, title and status
```

**Fully automatic mode (`QA_AGENT_AUTONOMOUS=true`, the default).** For commits, nobody needs to step in:
- **Requirements:** a commit without an `Acceptance:` section has its requirements **inferred by the AI** from the
  commit message and the diff. The changed code is sent to Gemini, redacted and size-limited, without
  secret-looking, lock or binary files.
- **Approvals:** the agent approves its own test cases and the data-changing tests. These run only on the
  isolated QA instance.
- **Bugs:** BugSnap bugs are created for failures the AI analysis classifies as product defects. Nothing is sent
  to Jira or FlowPilot.
- **Labels:** everything the agent decided is labelled in the dashboard and the report: "AI-inferred, not
  verified by a person", "Approved by agent", and bugs created by the agent.
- **AI quota:** when Gemini refuses requests (rate limit or used-up daily quota), the run waits as long as
  Gemini asks and resumes by itself from the same stage, also after a backend restart (*Waiting for AI
  quota*; *Try now* on the monitor page). It gives up after `QA_AGENT_AI_QUOTA_MAX_WAIT_MS` without
  progress (default 25 hours).
- **No manual steps:** a commit made while another agent run works is *Queued* and starts by itself (oldest
  first). A commit made while the backend is down is queued by the hook in `.git/bugsnap-qa-pending.jsonl` and
  received when the backend starts. Work a backend restart interrupted continues by itself.

Agent runs started from the dashboard still wait for a person. With `QA_AGENT_AUTONOMOUS=false`, generated
test cases stay drafts until a person approves them, and a commit without an `Acceptance:` section gets none.

The *AI QA Agent* overview lists each commit under *After each commit*, with its result and agent run.
Details: `docs/QA_AGENT.md`, *Automatic runs after a commit* and *Fully automatic mode*.

Database: migrations `013_add_qa_commit_triggers.sql` (table `qa_commit_triggers`) and
`014_add_qa_commit_trigger_agent_jobs.sql` (two columns on it), and `015_add_qa_autonomous_mode.sql`
(`requirements_source` on features, `approved_by` on test cases, `created_by` on QA bugs); no data changes.
`016_fix_qa_keys_past_999.sql` fixes QA IDs past 999 (`FEAT-1000` was cut to the duplicate `FEAT-100`; the same
for run, agent run and commit IDs, and for test case IDs in code); IDs below 1000 do not change.
Settings: `QA_COMMIT_TRIGGER_ENABLED` (default `true`), `QA_AGENT_AUTONOMOUS` (default `true`),
`QA_AGENT_AI_QUOTA_MAX_WAIT_MS` (default 90000000, 25 hours).
API additions: features have `requirementsSource`, test cases `approvedBy`, QA bugs `createdBy`, and report
features `requirementsSource` (with `testCases.approvedByAgent`). Fully automatic agent runs for a commit without
acceptance criteria start with the stage `infer` and have `options.inferFromCommit`; a run waiting for the AI
quota has `status: "waiting"` and `waitingFor.reason: "ai_quota"` with `resumeAt`, its stage counts
`aiQuotaWaits`, and a commit trigger's `agentJob` then has `aiQuotaResumeAt`. A run queued behind another
agent run has `status: "waiting"` and `waitingFor.reason: "queued"`; a commit trigger's `agentJob` has
`waitingReason` (`"ai_quota"`, `"queued"`, or null for a person's step).
`POST /api/qa-agent/agent/jobs/:id/continue` on such a run tries again at once.

| Endpoint | What it does |
|---|---|
| `POST /api/qa-agent/commit-trigger` | `{ commit, branch? }` (7–40 hex characters, a commit of this repository) → **202** with the new trigger and `duplicate: false`. The same commit again → **200** with the existing trigger and `duplicate: true`. Not a commit → 400. Turned off → 409 `COMMIT_TRIGGER_DISABLED` |
| `GET /api/qa-agent/commit-triggers` | `{ enabled, triggers }`, the last 50, newest first: status, message, the commit's feature, `matchedFeatures` (with reasons), `testCases` run, `leftOut` (with reasons), `run`, `agentJob` (`{ id, jobKey, status, waitingFor }` or null) and `agentNote` |
| `GET /api/qa-agent/commit-triggers/:id` | One trigger; `run` includes its totals |

#### CI/CD pipeline (GitHub Actions)

`.github/workflows/qa-agent.yml` runs the QA Agent on GitHub Actions for:
- pushes
- pull requests
- merges to develop or main
- a nightly run
- manual runs

Each job:
1. Starts BugSnap on the runner and imports the approved tests that you exported from the dashboard and committed as `qa/catalog.json`.
2. Detects and classifies the change, maps it to features and runs the right scope with real Playwright runs.
3. Analyses failures, prepares defect drafts and evaluates the quality gate in `qa/quality-gates.json`.

Results:
- The `qa-agent-results` artifact: HTML, PDF, Excel and JSON reports, JUnit XML, screenshots and traces.
- The `QA-Agent-Report.pdf` artifact: the PDF report as a plain PDF file, **not a zip**, linked from the job summary.
- A detailed job summary on the run page: every test result, the failure analysis, the bugs, the quality gate rules and the readiness.
- The **Test suite** job runs every Playwright test of the project, Instant Replay included. Its results are on the run page
  (pass/fail for every test, with errors) and in `Test-Report.pdf` (not zipped).
- The job summary and one pull request comment.
- *AI QA Agent → CI/CD Automation* in the dashboard, which imports finished pipelines with *Sync from GitHub*.

AI is optional: set the `GEMINI_API_KEY` secret and the `GEMINI_MODEL` variable to enable it. Without AI, the job runs the approved tests only.

Pushes are **fully automatic** (`"autonomous": true` in `qa/quality-gates.json`) when AI is available.
- The agent writes, approves and runs tests for the change, and runs data-changing tests in the runner's throwaway database.
- The dashboard then keeps those tests, marked for review, and creates the bugs (if its `QA_AGENT_AUTONOMOUS` is on).
- The gate then also rests on tests nobody reviewed. This is labelled everywhere; set it to `false` to gate on reviewed tests only.

The workflow never deploys, pushes or commits.

Setup, scopes, gates, security and limits: [docs/QA_AGENT.md, section 18](docs/QA_AGENT.md#18-cicd-pipeline).

### Jira integration (Milestone 9, first edition — hidden)

> The Atlassian Jira Cloud screens are hidden in the dashboard since the FlowPilot integration
> replaced them. The code, the database tables and the automated tests are kept; build the dashboard
> with `VITE_ENABLE_JIRA=true` to show them again.

QA engineers connect Jira Cloud once in **Settings** (Screen 9), then send an **approved** report
from the bug's **Jira** tab (Screen 10). The result (Screen 11) shows the Jira issue key, its URL
and an **Open in Jira** button. Jira Server / Data Center is not supported.

**One-time setup (administrator)**

1. Go to https://developer.atlassian.com/console/myapps/ → **Create** → **OAuth 2.0 integration**.
2. **Permissions** → **Jira API** → **Add**, then **Configure** and add the classic scopes
   `read:jira-work`, `write:jira-work` and `read:jira-user`. (`offline_access`, for refresh tokens,
   is requested by BugSnap AI automatically.)
3. **Authorization** → **OAuth 2.0 (3LO)** → callback URL
   `http://localhost:5000/api/jira/oauth/callback` (must match `JIRA_REDIRECT_URI` exactly).
4. **Settings**: copy the **Client ID** and **Secret** into `backend/.env` as `JIRA_CLIENT_ID` and
   `JIRA_CLIENT_SECRET`.
5. `npm run jira:key` and put the printed `JIRA_TOKEN_ENCRYPTION_KEY=…` line in `backend/.env`.
6. Restart the backend. `/api/health` shows `"jira": { "configured": true }`.

While the Atlassian app is not shared (**Distribution** → *Sharing*), only its owner can authorize it.

**Authentication flow (OAuth 2.0 3LO)**

1. **Connect Jira** navigates the browser to `GET /api/jira/oauth/connect`. The backend creates a
   random 256-bit `state`, stores only its SHA-256 hash (10-minute expiry, single use) and puts the
   state in an `HttpOnly`, `SameSite=Lax` cookie limited to `/api/jira/oauth`.
2. The browser is redirected to Atlassian's consent page (`auth.atlassian.com/authorize`,
   `audience=api.atlassian.com`, `prompt=consent`) and the user approves.
3. Atlassian redirects to `/api/jira/oauth/callback`. The state must match **both** the cookie of the
   same browser and an unexpired stored hash (CSRF and login-injection protection); it is then deleted.
4. The backend exchanges the code for tokens (`POST auth.atlassian.com/oauth/token`, with the client
   secret, server side only), finds the Jira site (`accessible-resources`) and the account name
   (`/rest/api/3/myself`), encrypts the tokens and stores the connection.
5. The browser returns to the dashboard with `?jira=connected` or `?jira=error&reason=…`.

API calls go to `https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/…` with the access token.
Tokens expiring within a minute are refreshed first; a `401` triggers one refresh and one retry.
Atlassian **rotates** refresh tokens, so the new one is stored every time and refreshes run under a
database row lock. A refused refresh (`invalid_grant`, e.g. access revoked) or a `401` after a fresh
token deletes the tokens and shows **Reconnect required**. **Disconnect** deletes the stored
connection; Atlassian has no token-revocation API, so to remove the app's access completely, also
remove it under *Connected apps* in the Atlassian account settings.

**Field mapping**

| BugSnap AI (approved report) | Jira |
|---|---|
| Bug title | Summary (max 255 characters, one line) |
| Description, reproduction steps (numbered), expected result, actual result | Description, as sections |
| Observed evidence (with sources) | Description section *Observed evidence (from the captured data)* |
| AI possible causes | A **separate** section *Possible causes (AI-generated hypotheses, not confirmed)* |
| JavaScript errors (first 5), page URL/title, browser, OS, viewport, screen, language, timezone | Description sections *JavaScript errors* and *Environment* |
| Capture ID, report version, approval time, severity (and the AI's suggestion if different), BugSnap priority | Description section *BugSnap AI*; the capture ID also goes to `JIRA_CAPTURE_ID_FIELD` if that field is on the project's create screen |
| Severity | Priority, through `JIRA_SEVERITY_PRIORITY_MAP`, matched by name against **the chosen project's** priorities; no match = nothing preselected |
| Screenshot | Attachment (PNG/JPEG, checked to be a real image, within `MAX_SCREENSHOT_MB` and the site's upload limit) |
| — | Labels: `bugsnap-ai` (editable) plus a fixed tracking label `bugsnap-<report id>` |

The description is plain text the user can edit (`## ` heading, `1. ` numbered step, `- ` bullet) and
is converted to Atlassian Document Format on the backend. All text comes from the same **sanitized**
document as the PDF/JSON exports, so passwords, tokens, keys, emails and card numbers are already
`[REDACTED…]`. Empty values are left out, never guessed.

Projects, issue types, fields and priorities are loaded **per project and issue type** from Jira.
Required fields BugSnap AI can't fill itself are shown in the form if they are text, number or
single choice; other required fields (e.g. cascading selects, user pickers) make that issue type
unusable, with a message naming them. Sub-task types are not offered (they need a parent issue).

**Submitting and duplicate protection**

- Only **approved** reports, at the revision the user saw (`409 REPORT_CONFLICT` otherwise).
- The user edits the fields and must confirm in a dialog; the API requires `"confirm": true`.
- The backend re-checks everything against fresh Jira metadata and the account's `CREATE_ISSUES`
  permission in the project before creating anything.
- One Jira issue per report version (`jira_submissions.report_id` is unique). A second send is
  refused with `409 JIRA_ALREADY_SUBMITTED`; simultaneous sends are serialized by a row lock and only
  one creates an issue (`409 JIRA_SUBMISSION_IN_PROGRESS` for the others).
- If Jira gives no clear answer (timeout, network error, 5xx), the submission is marked *unknown*.
  The next attempt first searches Jira for the tracking label and links the issue it finds instead
  of creating a second one.
- A failed upload of the screenshot never removes the created issue; the result says why it was not
  attached (no permission, attachments disabled, file invalid, Jira error).
- On failure the form keeps everything the user typed and offers **Try again**.

**Security summary:** client secret, encryption key and tokens exist only on the backend (never in
the dashboard, `localStorage`, the extension or API responses); tokens are AES-256-GCM encrypted
at rest and the database refuses unencrypted values; logs contain method, path and HTTP status only;
Jira error messages are shortened and redacted before they are shown; CORS blocks other websites,
and state-changing endpoints need a JSON body with `"confirm": true`.

**Jira error codes** (`error.code`): `JIRA_NOT_CONFIGURED` 503, `JIRA_NOT_CONNECTED` 409,
`JIRA_REAUTH_REQUIRED` 409, `JIRA_NOT_CONFIRMED` 400, `JIRA_PERMISSION_DENIED` 403, `JIRA_NOT_FOUND` 404,
`JIRA_REJECTED` 422 (with Jira's field messages), `JIRA_RATE_LIMITED` 429 (with `Retry-After`),
`JIRA_TIMEOUT` 504, `JIRA_UNAVAILABLE` / `JIRA_INVALID_RESPONSE` 502, `JIRA_RESULT_UNKNOWN` (retry is
safe), `JIRA_CONFIRM_RETRY` 409, `JIRA_ALREADY_SUBMITTED` 409, `JIRA_SUBMISSION_IN_PROGRESS` 409,
`JIRA_CLIENT_REJECTED` 503.

#### Manual Jira integration test (real Jira test project)

The automated tests use a fake Jira. Before relying on the integration, run this once against a
**Jira Cloud test site** (a free Jira Cloud site works) with a throw-away project, e.g. key `BSTEST`.

| # | Step | Expected |
|---|---|---|
| 1 | Do the one-time setup above; restart the backend | `/api/health` → `"jira": { "configured": true }`; Settings → *Not connected* |
| 2 | Settings → **Connect Jira**; on Atlassian click **Cancel** | Back in Settings: "access was not granted"; still *Not connected* |
| 3 | **Connect Jira** again and **Accept** | "Jira connected"; your site URL and display name; no email shown |
| 4 | Browser DevTools → Application: Local/Session Storage and cookies for `localhost:5180` | No Jira token anywhere |
| 5 | `psql`/pgAdmin: `SELECT access_token_encrypted FROM jira_connections` | Starts with `v1:`; no readable token |
| 6 | Capture a bug, analyze, review, approve; open its **Jira** tab | Form prefilled; only projects you can create issues in |
| 7 | Choose `BSTEST` → **Bug** | Priority preselected from the severity (if the project has that priority name) |
| 8 | Edit the summary, add a label, keep **Attach the screenshot** → **Send to Jira** → **Cancel** | Nothing created in Jira |
| 9 | **Send to Jira** → **Create issue** | *Issue successfully created!*, key `BSTEST-n`, **Open in Jira** opens the issue |
| 10 | Check the issue in Jira | Summary as edited; description sections (observed evidence and AI causes separate; capture ID); priority; labels incl. `bugsnap-…`; screenshot attached |
| 11 | Reload the BugSnap AI Jira tab; try to send again via the API (`POST /api/captures/<id>/jira`) | Result still shown; API answers `409 JIRA_ALREADY_SUBMITTED`; no second issue |
| 12 | Choose a project with a required custom field (if you have one) | The field is shown and required, or the issue type is explained as unusable |
| 13 | Atlassian account → *Connected apps* → remove the BugSnap app; open the Jira tab again | After the next Jira call: *Reconnect required* |
| 14 | Settings → **Disconnect Jira** → confirm | *Not connected*; `jira_connections` is empty |
| 15 | Delete the `BSTEST` issue(s) in Jira | Clean-up |

**Known limitations**

- BugSnap AI has **no user accounts**: there is one Jira connection per installation, and everybody
  using this dashboard acts as that Jira account. Jira's own permissions are the only authorization
  for Jira actions.
- If the account can access several Jira sites, the first one is used unless `JIRA_SITE_URL` is set.
- Up to 50 projects are listed (the API supports `?query=` and `?startAt=`; the form has no search box).
- Supported extra required fields: single-line text, multi-line text, number and single choice.
- One Jira issue per report version; changes made after sending are not synced to Jira, and nothing
  is read back from Jira (status, comments).
- Duplicate detection after an unclear answer depends on Jira's search index; an issue created in
  the last few seconds may not be found yet (wait a moment before retrying). If the issue type has no
  Labels field, the user is asked to check Jira and confirm before retrying.
- The screenshot is not redacted (it is an image); the form warns before attaching it.

### Instant Replay (screen recording)

Instant Replay keeps the last **15, 30 or 60 seconds** of one browser tab, so a bug comes with a
video of what led up to it.

1. Open the page to test, click the BugSnap AI icon and, under **Screen recording**, choose the
   length (options: length, quality profile, excluded sites) and click **Enable Instant Replay**.
   The popup shows **Instant Replay Active - Last 30 Seconds** and the toolbar icon shows `REC`.
2. Use the page. **Pause Recording** / **Resume Recording** / **Stop Recording** are in the popup.
   Stop deletes everything buffered.
3. Click **Capture Bug**. The capture form shows the clip (play it, or **Remove recording**).
4. Click **Capture and Save**. The bug and screenshot are saved first; then the video is uploaded
   and the form says **Recording saved successfully (N s of video)**. If the upload fails, the bug
   stays saved with its screenshot and **Retry upload** appears.
5. In the dashboard, **Bug details → Evidence → Screen Recording** plays the video (−5 s / +5 s,
   speed, fullscreen, download, delete).

**How it works.** The popup asks Chrome for a stream of the tab (`chrome.tabCapture`, which needs
your click on the icon). An offscreen document (`offscreen/recorder.html`) records it with
`MediaRecorder` (WebM, VP8 preferred, video only, no audio): **one encoder**, restarted every N/3
seconds so the buffer is a list of short, complete segments. Old segments are dropped. On
**Capture Bug** the newest segments covering N seconds are joined into one WebM without
re-encoding (`shared/replay/webmConcat.js`), the duration is written into the file, and the clip
is checked by loading it into a `<video>` element. Only a playable video is attached. The clip is
handed to the capture form through the extension's IndexedDB (deleted after upload, cancel, or
one hour). The backend checks the WebM structure again before storing it.

| Profile | Resolution | Frame rate | Bitrate |
|---|---|---|---|
| Standard (default) | up to 1280×720 | 15 fps | 1 Mbit/s |
| Low | up to 854×480 | 10 fps | 0.5 Mbit/s |

**Privacy.** Tab recording captures the **pixels** of the page: everything shown in the tab is
recorded, including passwords, personal data or confidential information on screen. **Nothing is
hidden or blurred automatically.** Pause recording (or add the site to **Excluded sites**) before
showing sensitive data. On an excluded site, recording pauses automatically and resumes when the
tab leaves it; Instant Replay cannot be started on one. Excluded-site detection uses the page
address only, and a few frames of the new page may be recorded before the pause takes effect.
The video stays in this browser and is uploaded **only** when you save a bug with it attached.
Only the chosen tab is recorded (not other tabs, windows or the desktop), and never audio.

**Limitations.**
- Chrome 116 or newer (needs `chrome.tabCapture.getMediaStreamId` and offscreen documents). Other
  browsers show "Instant Replay is not available in this browser".
- One tab at a time. A capture from a different tab is saved without video (the form says why).
- Recording stops when the recorded tab is closed, when Chrome ends the capture, or when the
  extension is reloaded/updated ("Instant Replay stopped because the extension was restarted…").
  The buffered video is lost then; enable Instant Replay again.
- Pages Chrome does not allow extensions to capture (`chrome://` pages, the Web Store) cannot be
  recorded.
- The clip covers between N and N + N/3 seconds (less if less was recorded, which the form says).
  Paused time is not in the video.
- Tab capture sends a frame only when the page changes; a still page shows as a still frame for
  that time.
- Recording costs CPU. Measured on the development machine (8 logical cores) with a worst-case
  page repainting every 33 ms: Standard about +6 % of total CPU, Low about +1–5 %. A buffered
  30-second Standard clip of that page took about 3.5 MB of memory.
- BugSnap AI has no user accounts, so recordings — like screenshots — can be read and deleted by
  anyone who can reach the backend API. Run the backend only on a trusted network.

### Permissions and why

| Permission | Why | Chrome install warning |
|---|---|---|
| `activeTab` | Read the current tab's title/URL and take its screenshot, only after you click the BugSnap AI icon | none |
| `storage` | Pass the screenshot from the popup to the capture form (`chrome.storage.session`: memory only, cleared when Chrome closes, unreadable by websites) | none |
| `tabCapture` | Instant Replay: get a video stream of the current tab. Chrome allows it only after you click the BugSnap AI icon on that tab | — |
| `offscreen` | Instant Replay: run the recorder in a hidden extension page (Manifest V3 service workers cannot record video and can be stopped at any time) | none |
| Content scripts on `http://*/*`, `https://*/*` | Record JavaScript errors from the moment a page starts loading, so errors that happened *before* you clicked Capture are included. `content/replay-guard.js` reports the page address to BugSnap AI **only while Instant Replay is on**, so recording can pause on excluded sites | "Read and change all your data on all websites" |

No `host_permissions`, cookies, scripting, history or network permissions are requested.

### Privacy and security

- The content scripts only listen for error events. They never read form fields, cookies,
  local storage, passwords or page text. A test types a fake card holder name into the test
  page and checks it is not saved.
- Nothing leaves your browser until you click **Capture and Save**.
- The backend stores only whitelisted fields. Anything else in the request (e.g. `cookies`,
  `password`) is dropped. Screenshots are checked to be real PNG/JPEG files.
- Page information comes only from the tab's address and title (never page content, form
  values, cookies or storage). Before it is stored, URL logins (`user:password@`) are removed and
  the values of parameters that usually hold secrets (`token`, `access_token`, `password`, `key`,
  `code`, `session`, `sid`, … in the query or in a `#key=value` fragment) become `REDACTED`. The form
  says how many values were replaced. Other parameters are kept as they are.
- Things you *should* know: JavaScript error messages written by the website could contain data
  the site put in them (they are redacted again before anything is sent to Gemini).

### Limitations of JavaScript error collection

BugSnap AI **does** record:
- Uncaught JavaScript errors (`window` `error` events)
- Unhandled promise rejections

BugSnap AI does **not** record (it is not a copy of the DevTools console):
- `console.log` / `console.warn` / `console.error` messages
- Network failures (e.g. HTTP 500 responses) and failed image/script loads
- Errors inside iframes
- Errors from pages opened **before** the extension was installed or reloaded. Reload the
  page first; the capture form explains this when it happens.
- Full details of errors from scripts on other domains (Chrome only reports `Script error.`)

Other limits: only the first 50 errors per page are kept (the count of dropped errors is
saved), and only the visible part of the page is captured, not the full scrolling page.
A website could fake extra error entries, because the error events pass through the page.

### Where data is stored

- **Capture details** are rows in the PostgreSQL `captures` table.
- **Screenshots** are files in `backend/uploads/screenshots/<capture id>.png` (git-ignored); the
  database stores only the file name. Deleting a capture deletes both.
- **Screen recordings** are files in `backend/uploads/recordings/<recording id>.webm` with a row in
  `capture_recordings`. Deleting the bug or the recording deletes the file. While recording, the
  buffer lives only in the extension's offscreen page (memory); a captured clip waits in the
  extension's IndexedDB until it is uploaded, cancelled or one hour old.
- **Old Milestone 3-4 captures** (`backend/data/captures/*.json`) are copied into PostgreSQL with
  `npm run db:import-files`, keeping their IDs, statuses, timestamps and screenshot files. The JSON
  files are left in place; delete `backend/data` yourself once the dashboard shows your captures.

### Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Popup shows an old version number, "URL not available", or "missing permission… click Reload" | Chrome only re-reads `manifest.json` when the extension is reloaded | `chrome://extensions` → ↻ **Reload** BugSnap AI |
| Popup **Screen recording** shows **Reload needed** | Chrome is still running the previous manifest (without `tabCapture`/`offscreen`). The browser's page reload (F5) on `chrome://extensions` does **not** reload extensions | Click the ↻ on the **BugSnap AI card** in `chrome://extensions`, then reopen the popup. If it still says Reload needed (or the page shows an error for BugSnap AI), click **Remove** and **Load unpacked** → `chrome-extension` again |
| Capture form says error collection "was not active on this page" | The tab was opened before the extension was installed/reloaded | Reload the website tab, reproduce the bug, capture again |
| Dashboard badge says "Database unavailable", or the API answers 503 | The local PostgreSQL server is not running (e.g. after a restart) | `npm run db:start`, then check `npm run db:status` |
| Backend log says "migration(s) pending" | New migration files | `npm run db:migrate` |
| "AI analysis is not configured" | `GEMINI_API_KEY` or `GEMINI_MODEL` missing | Set both in `backend/.env` (`npm run ai:models` lists models), restart the backend |
| "The AI model … was not found" | `GEMINI_MODEL` is not available to your key. **`ai:models` can list models a new key may not use** (e.g. `gemini-2.5-flash` is "no longer available to new users") | Pick another listed model; `gemini-3-flash-preview` works with new keys |
| "The AI service rejected the API key" | `GEMINI_API_KEY` is wrong, incomplete or revoked | Copy the key again from aistudio.google.com/apikey into `backend/.env`, restart the backend |
| "The AI service is unavailable right now" | The model is overloaded ("high demand"); usually temporary | Click **Try again** after a minute, or switch `GEMINI_MODEL` |
| "Cannot reach the BugSnap AI backend" when saving | Backend not running | `npm run dev:backend`, then click Capture and Save again (your form is kept) |
| "Could not capture a screenshot" | Chrome refused the screenshot (no toolbar click, or a protected page) | Click the toolbar icon on the page and try again |
| "The dashboard is not running" | Frontend not started | `npm run dev:frontend` |
| "Browser system pages… cannot be captured" | `chrome://`, Web Store, `file://` and similar pages | Expected: use a normal website |
| Settings → FlowPilot *Not set up* | `FLOWPILOT_EMAIL` / `FLOWPILOT_PASSWORD` missing in `backend/.env` | Follow *FlowPilot integration → One-time setup*, restart the backend |
| FlowPilot "cannot be reached at http://localhost:8001" | The FlowPilot API is not running (or not on port 8001) | Start it (Terminal A in the one-time setup) |
| FlowPilot "rejected the BugSnap AI account" | Wrong email/password, the account is deactivated, or its email uses a reserved domain (`.test`, `.local`) | Fix `FLOWPILOT_EMAIL` / `FLOWPILOT_PASSWORD` (or the account in FlowPilot), restart the backend; BugSnap AI retries sign-in after one minute |
| FlowPilot *Needs attention* | A check failed: missing permission, project BUGSNAP missing, owned by another account, or inactive | Do what the failing check says in FlowPilot, then **Check again** |
| Settings → Jira says *Not set up* (only with `VITE_ENABLE_JIRA=true`) | `JIRA_CLIENT_ID`, `JIRA_CLIENT_SECRET` or `JIRA_TOKEN_ENCRYPTION_KEY` missing (the page lists which) | Follow *Jira integration → One-time setup*, restart the backend |
| Atlassian shows "redirect_uri is not registered" / "invalid callback" | The callback URL in the Atlassian app differs from `JIRA_REDIRECT_URI` | Make them identical (scheme, host, port, path) |
| "the sign-in link expired or did not come from this browser" | The consent page was left open over 10 minutes, or the callback opened in another browser/profile | Click **Connect Jira** again and finish within 10 minutes in the same browser |
| "Atlassian rejected the app credentials" | Wrong `JIRA_CLIENT_ID`/`JIRA_CLIENT_SECRET`, or the secret was rotated | Copy both again from the Atlassian developer console, restart the backend |
| *Reconnect required* | Access was revoked in Atlassian, the refresh token expired (90 days unused), or `JIRA_TOKEN_ENCRYPTION_KEY` changed | Settings → **Reconnect Jira** |
| No projects in the Jira form | The Jira account cannot create issues in any project | Ask a Jira admin for the *Create issues* permission |

---

## Demonstration Guide

A 10-minute walkthrough of the whole workflow. Before the demo:

1. `npm run db:start`, then in separate terminals `npm run dev:backend`, `npm run dev:frontend`
   and `npm run test-pages`.
2. **For real AI analysis:** put a real `GEMINI_API_KEY` and a `GEMINI_MODEL` (from
   `npm run ai:models`) in `backend/.env` and restart the backend. Check
   http://localhost:5000/api/health shows `"ai": { "configured": true }`. Without them, every
   other step works and **Generate AI Report** explains that AI is not configured.
3. Load the extension (see *Loading the Chrome Extension*), pin it, and **reload** it if you
   changed any extension file.
4. Optional: run `npm test` and `npm run test:summary` beforehand to show the test summary page.
5. **For FlowPilot (steps 11-12):** start FlowPilot and complete *FlowPilot integration → One-time setup*.
   Without it, Settings and the bug page's FlowPilot step explain that FlowPilot is not set up.

| # | Show | Where | What to point out |
|---|---|---|---|
| 1 | Restricted page | Open `chrome://extensions`, click the BugSnap AI icon | Capture is disabled, with the reason |
| 2 | Capture a bug | Open http://localhost:5500/js-error-page.html, click the icon → **Capture Bug** | Page title/URL detected; screenshot taken |
| 3 | Form validation | Click **Capture and Save** with an empty title | Field errors, nothing saved |
| 4 | Save evidence | Fill title, description (e.g. include an email address), expected/actual → **Capture and Save** | Screenshot, collected JavaScript errors, browser info, unique capture ID |
| 5 | Dashboard | Popup → **Open Dashboard** | Totals, search, status filter, the new *Draft* bug |
| 6 | Bug details | **View** (or the bug title) | One page: workflow steps; Evidence column with screenshot, captured details, **Show N errors** with stack traces |
| 7 | AI report | **Generate AI Report** | *AI suggestion* notes: evidence summary, suggested severity, missing information; in *Analysis details*: "1 email address redacted"; status *AI draft* |
| 8 | Review | Same page: edit the title, choose a priority, add a step → **Save Changes** | Status *Reviewed*; checklist; original AI draft kept |
| 9 | Approve | **Approve Report** → confirm | Status *Approved*, read-only, capture approved on the dashboard |
| 10 | Export | Step 4 on the same page → **Export PDF** and **Export JSON** | Download confirmation; the email is `[REDACTED_EMAIL]` in both files |
| 11 | FlowPilot connection | **Settings** → FlowPilot integration | *Connected*: BugSnap AI Bot with the least-privilege role, project BugSnap AI (BUGSNAP), three passing checks; no credentials shown |
| 12 | Create FlowPilot Bug | Approved bug → step 4 → **Create FlowPilot Bug** → adjust the priority → confirm | Prefilled Bug, reviewer's priority, evidence vs. AI hypotheses kept apart; result with `BUGSNAP-n` and **Open in FlowPilot** |
| 13 | Quality | `test-summary/index.html` and `npm run test:report` | Test totals per testing area; full Playwright report |

To reset the demo, delete the demo bugs from the dashboard (**Delete** asks for confirmation).

## Running Playwright Tests

```bash
npm test               # all tests (starts backend, frontend and test pages automatically)
npm run test:headed    # with a visible browser window
npm run test:report    # open the HTML report from the last run
npm run test:summary   # one-page summary by testing area → test-summary/index.html
```

The summary page is built from `test-summary/results.json`, which every `npm test` run writes.
It shows totals, pass rate, results per test project and per testing area, and every failure.

Tests start **their own servers and databases**, so they never touch your dev servers or your
real data. **The local PostgreSQL server must be running** (`npm run db:start`).

| Port | Test server | Database | Used by |
|---|---|---|---|
| 5100 | Backend | `bugsnap_ai_test` | Extension capture, API and database tests |
| 5101 | Backend | `bugsnap_ai_dashboard_test` | Dashboard tests only. They check exact totals, so nothing else writes here |
| 5174 | Dashboard, connected to 5101 | | Dashboard and frontend tests |
| 5175 | **Production build** of the dashboard (`vite build` + `vite preview`), connected to 5100 | | End-to-end workflow test: the extension and the dashboard share one backend |
| 5500 | Test pages | | Extension tests |
| 5199 | Fake Gemini API (`tests/mocks/fakeGeminiServer.js`) | | AI analysis tests. Both test backends use the real SDK pointed here; **no real API key is used** |
| 5102-5104 | Backends started by `tests/db/failures.spec.js` with a wrong password, a stopped database and a missing database | | Database failure tests |
| 5105-5106 | Backends started by `tests/db/ai-config.spec.js` | `bugsnap_ai_test` | AI configuration tests |
| 5198 | Fake Atlassian OAuth + Jira Cloud REST API (`tests/mocks/fakeJiraServer.js`) | | Jira tests. **No real Jira account is used** |
| 5110 | Backend with Jira configured (test-only client ID/secret/encryption key), pointed at 5198 | `bugsnap_ai_jira_test` | Jira tests only (`tests/jira`) |
| 5176 | Dashboard, connected to 5110 | | Jira browser tests (Screens 9-11) |
| 5111 | Backend started by the Jira log test (J-17), so its log can be read | `bugsnap_ai_jira_test` | Checks no secret is ever logged |
| 5197 | Fake FlowPilot API (`tests/mocks/fakeFlowPilotServer.js`) | | FlowPilot tests. **No real FlowPilot or account is used** |
| 5112 | Backend with a test-only FlowPilot account, pointed at 5197 | `bugsnap_ai_flowpilot_test` | FlowPilot tests only (`tests/flowpilot`) |
| 5177 | Dashboard, connected to 5112 | | FlowPilot browser tests |
| 5113-5114 | Backends started by the FlowPilot log test (F-40): one normal, one with FlowPilot unreachable | `bugsnap_ai_flowpilot_test` | Checks no secret is logged, and the "cannot be reached" message |
| 5195 | Fake GitHub REST API + artifact storage (`tests/mocks/fakeGithubServer.js`) | | QA Agent CI/CD tests. **No real GitHub repository or token is used** |
| 5130 | Backend in CI runner mode (`QA_CI_RUNNER=true`), with its QA instance on 5144/5145 | `bugsnap_ai_ci_test` (+ `bugsnap_ai_qa_run_ci_test`) | CI/CD tests only (`tests/ci`): catalog import and real pipelines |
| 5131 | Backend that syncs from the fake GitHub (test-only token) | `bugsnap_ai_ci_dashboard_test` | CI/CD tests: import and dashboard |
| 5179 | Dashboard, connected to 5131 | | CI/CD Automation browser test |

The FlowPilot tests share one FlowPilot session, so the `flowpilot` project runs with **one worker**.
The other test backends run with FlowPilot settings empty, so tests never reach a real FlowPilot even
when `backend/.env` contains the real account. `npm run test:flowpilot-contract` (not part of `npm test`)
checks the integration against a real FlowPilot backend on a temporary database (ports 8011, 5115, 5196).

The Jira tests share one Jira connection (BugSnap AI has one per installation), so the `jira`
project runs with **one worker**. The 5100/5101 backends run with all Jira settings empty, even
if your `backend/.env` configures a real Jira.

Each test database is migrated and emptied (`db:reset-test`, which refuses any database whose
name does not end in `_test`) when its test backend starts. The dashboard tests run one at a
time (`mode: 'serial'`); don't run them with `--repeat-each` and several workers, because the
copies would share one backend.

Playwright cannot click Chrome's toolbar, so the browser tests load a temporary copy of the
extension with `tabs` + `<all_urls>` added, which simulates the `activeTab` grant
(see `tests/e2e/fixtures/extension.js`). The real `manifest.json` is unchanged, and a unit
test checks its permissions.

Tests against real websites need internet access and are skipped by default:

```bash
# PowerShell
$env:BUGSNAP_NETWORK_TESTS=1; npx playwright test real-sites
# Git Bash / macOS / Linux
BUGSNAP_NETWORK_TESTS=1 npx playwright test real-sites
```

### Regenerating the icons

Edit `chrome-extension/icons/icon.svg`, then run `npm run icons`.
