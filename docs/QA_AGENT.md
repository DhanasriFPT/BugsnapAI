# BugSnap AI QA Agent

The AI QA Agent is part of BugSnap AI: the same Express backend, PostgreSQL database, React dashboard and
Gemini integration. It takes a feature (entered by hand or detected from git), designs test cases with AI
for people to approve, turns approved cases into Playwright tests, runs them for real against an isolated
copy of BugSnap, analyses failures, prepares BugSnap bugs and produces reports and history.

Everything it shows comes from stored data or real execution. Nothing is simulated: if Playwright, the QA
instance or the AI is unavailable, the agent stops with that error.

User guide: the *AI QA Agent* section of [README.md](../README.md). This document covers architecture,
changes, validation and limitations.

## 1. Architecture

```
 React dashboard (frontend/src/pages/qa, components/qa)          sidebar: AI QA Agent, 11 pages
        │  fetch /api/qa-agent/*
        ▼
 Express  routes/qaAgentRoutes.js → controllers/qaAgentController.js
        │
        ▼
 services/                                   qa-agent/ (pure logic, no HTTP)
   qaFeatureService     ── git, impact ────▶   git/gitClient, featureAnalyzer/*
   qaTestCaseService    ── AI design ──────▶   testGenerator/* (prompt, schema, context)
   qaAutomationService  ── AI step plans ──▶   automation/stepPlan (validate + compile to TS)
   qaExecutionService   ── real runs ──────▶   environment/* (isolated QA instance), runner/playwrightRunner
   qaFailureService     ── AI analysis ────▶   failureAnalysis/* (signals, grounding)
   qaReportService      ── reports ────────▶   reports/* (report, HTML, Excel, PDF), history/*
   qaAgentService       ── orchestration: 12 stages, waits, cancel, retry, resume
   qaSettingsService    ── read-only configuration
        │
        ▼
 repositories/postgresQa*Repository.js  →  PostgreSQL (migrations 006–011)
        │
        ▼
 ai/  (existing Gemini client: generateJson, redaction)   — the agent adds prompts, not a new AI client
```

**Isolated execution.** Tests never touch the BugSnap you use. The agent starts a second, supervised copy
of BugSnap (backend 5120, frontend 5121) on its own database `bugsnap_ai_qa_run`, which is emptied before
every run. That copy has no AI key, Jira or FlowPilot credentials. Playwright runs as a separate program
with a minimal environment, headless Chromium, limited workers and time limits.

**AI never writes code.** For automation the AI returns a *step plan* in a small JSON language (goto, click,
fill, expectVisible, apiRequest …). BugSnap validates every step (paths must stay on the application,
selectors come from the page's real accessibility tree, no arbitrary code) and compiles it to TypeScript
from fixed templates. Plans that fail validation cannot run.

**People decide.** Generated test cases are drafts until approved. Data-changing tests run only after
approval for that run. Bugs are created only when a person asks. Duplicate failures link to the existing
bug.

## 2. Implementation summary (six phases)

| Phase | Delivered |
|---|---|
| 1 Features and git detection | Features by hand or from a commit, branch comparison, uncommitted changes or a file list; impacted modules, related APIs, pages, existing regression tests, risk with reasons, missing requirements |
| 2 Test cases | AI requirement analysis, scenarios and test cases (traced to acceptance criteria, duplicates removed); repository with filters, editing with versions, bulk approve, CSV and Excel export |
| 3 Automation and execution | Step plans validated against real page snapshots and compiled to Playwright; real runs on the isolated QA instance; results, steps, durations, masked failure screenshots, console errors and failed requests |
| 4 Failure analysis and defects | AI classification grounded in the recorded evidence (product defect, test issue, test data, environment, flaky, unknown); BugSnap bugs from failures, with duplicate linking |
| 5 Reports and history | Execution report (16 sections, rule-based verdict) as PDF, Excel, HTML and JSON; build and scope recorded per run; run comparison; quality dashboard with charts |
| 6 Orchestration | One coordinated agent run through 12 stages with approval waits, live progress, cancel, retry and resume; history-aware test generation; Defect Analysis; read-only Agent Settings; traces for failed tests |

## 3. Files created

| Area | Files |
|---|---|
| Backend: HTTP | `backend/routes/qaAgentRoutes.js`, `backend/controllers/qaAgentController.js`, `backend/validators/qaFeatureValidator.js`, `backend/validators/qaTestCaseValidator.js` |
| Backend: services | `backend/services/qaFeatureService.js`, `qaTestCaseService.js`, `qaAutomationService.js`, `qaExecutionService.js`, `qaFailureService.js`, `qaReportService.js`, `qaAgentService.js`, `qaSettingsService.js` |
| Backend: agent logic | `backend/qa-agent/` — `git/gitClient.js`; `featureAnalyzer/impactAnalyzer.js`, `requirements.js`; `testGenerator/context.js`, `prompt.js`, `schema.js`; `export/testCaseExport.js`; `automation/prompt.js`, `stepPlan.js`; `environment/qaEnvironment.js`, `processes.js`, `supervise.mjs`, `inspectPages.mjs`; `runner/playwrightRunner.js`; `failureAnalysis/analysis.js`, `signals.js`; `reports/executionReport.js`, `renderHtml.js`, `renderXlsx.js`, `renderPdf.js`; `history/buildInfo.js`, `compareRuns.js` |
| Backend: data | `backend/repositories/postgresQaFeatureRepository.js`, `postgresQaTestCaseRepository.js`, `postgresQaAutomationRepository.js`, `postgresQaAgentJobRepository.js`; migrations `006`–`011` |
| Frontend: pages | `frontend/src/pages/qa/` — Overview, Features, Feature detail/new, Generate, Test cases, Test case detail, Automation, Runs, Run detail, Run report, History (reports and history), Monitor, Defects, Settings |
| Frontend: components | `frontend/src/components/qa/` (16 files, including `QaCharts.jsx`, `QualityDashboard.jsx`, `FailureAnalysis.jsx`, `RunComparison.jsx`), `frontend/src/hooks/useApiLoad.js`, `frontend/src/services/qaAgentApi.js` |
| Tests | `tests/unit/qaFeatureAnalyzer.spec.js`, `qaTestGenerator.spec.js`, `qaStepPlan.spec.js`, `qaFailureAnalysis.spec.js`, `qaExecutionReport.spec.js`; `tests/api/qaFeatures.spec.js`, `qaTestCases.spec.js`, `qaAutomation.spec.js`; `tests/e2e/qaAgent.spec.js` |
| Docs | `docs/QA_AGENT.md` (this file) |

## 4. Files modified

| File | Change |
|---|---|
| `backend/config/env.js`, `backend/.env.example` | `QA_AGENT_*` settings (repository, QA instance ports and database, workers, time limits, traces) |
| `backend/routes/index.js` | Mounts `/api/qa-agent` |
| `backend/repositories/index.js` | Registers the QA repositories |
| `backend/package.json`, `package-lock.json` | `exceljs` for Excel (PDF uses the existing `pdfkit`) |
| `backend/scripts/localPostgres.js`, `resetTestDatabase.js` | QA databases; test reset includes the QA tables |
| `frontend/src/App.jsx`, `constants/navigation.js` | QA routes and the AI QA Agent sidebar section |
| `frontend/src/index.css` | QA page, chart and monitor styles |
| `frontend/src/components/StatCard.jsx`, `services/api.js` | Optional test ID; the request helper is exported for the QA API client |
| `playwright.config.js`, `tests/mocks/fakeGeminiServer.js` | QA instance ports for tests; fake AI answers for test design, step plans and failure analysis |
| `tests/db/database.spec.js`, `tests/e2e/navigation.spec.js` | New tables and the 16-item sidebar |
| `.gitignore`, `README.md` | QA work folder ignored; user guide |

No existing business logic was changed. Bugs created by the agent are ordinary BugSnap captures, created
through the existing capture repository.

## 5. Database changes

All are new tables or new columns with defaults; no existing data is changed or deleted.

| Migration | Adds |
|---|---|
| `006_add_qa_features.sql` | `qa_features` (feature, source, changed files, impact, risk, acceptance criteria) |
| `007_add_qa_test_cases.sql` | `qa_generation_runs`, `qa_test_cases` (versioned, draft/approved, traced to criteria) |
| `008_add_qa_automation.sql` | `qa_automation_scripts`, `qa_execution_runs`, `qa_execution_results` |
| `009_add_qa_failure_analysis.sql` | `qa_failure_analyses`, `qa_defects` (link from a failed result to a BugSnap capture) |
| `010_add_qa_run_history.sql` | `build`, `scope`, `test_suite` on runs; `test_case` snapshot on results |
| `011_add_qa_agent_jobs.sql` | `qa_agent_jobs` (agent runs, stages, waits, status) |
| `013_add_qa_commit_triggers.sql` | `qa_commit_triggers` (one row per commit sent by the git hook: status, related features, tests run and left out, run) |
| `014_add_qa_commit_trigger_agent_jobs.sql` | `agent_job_id`, `agent_note` on `qa_commit_triggers` (the agent run started from the commit's acceptance criteria) |
| `015_add_qa_autonomous_mode.sql` | `requirements_source` on `qa_features`, `approved_by` on `qa_test_cases`, `created_by` on `qa_defects` (what the fully automatic agent did on its own) |
| `016_fix_qa_keys_past_999.sql` | Fixes `FEAT-`, `RUN-`, `AGENT-` and `COMMIT-` keys past 999 (`lpad` cut 1000 to "100"); keys below 1000 are unchanged. Test case keys (`TC_…`) get the same fix in code |

## 6. API endpoints

All under `/api/qa-agent`.

| Area | Endpoints |
|---|---|
| Overview | `GET /overview`, `GET /repository`, `GET /dashboard` |
| Features | `POST /features/detect`, `GET`/`POST /features`, `GET`/`PUT`/`DELETE /features/:id`, `POST /features/:id/redetect`, `POST /features/:id/generate`, `GET /features/:id/analysis` |
| Test cases | `GET /test-cases`, `GET /test-cases/export.csv`, `GET /test-cases/export.xlsx`, `POST /test-cases/approve`, `POST /test-cases/regenerate`, `POST /test-cases/delete`, `GET`/`PUT`/`DELETE /test-cases/:id`, `POST /test-cases/:id/reopen` |
| Automation | `GET /automation`, `POST /automation/generate`, `GET /test-cases/:id/automation`, `GET /test-cases/:id/automation/script.ts` |
| QA instance | `GET /environment`, `POST /environment/start`, `POST /environment/stop` |
| Runs | `GET`/`POST /runs`, `GET /runs/:id`, `POST /runs/:id/cancel`, `GET /runs/:id/log`, `GET /runs/:id/results/:resultId/artifacts/:index` |
| Failures | `POST /runs/:id/results/:resultId/analysis`, `POST /runs/:id/results/:resultId/defect`, `GET /failures` |
| Reports | `GET /runs/:id/report`, `GET /runs/:id/report.{pdf,xlsx,html,json}`, `GET /runs/:id/compare?with=`, `GET /history` |
| Agent | `GET`/`POST /agent/jobs`, `GET /agent/jobs/:id`, `POST /agent/jobs/:id/continue`, `/retry`, `/cancel` |
| Settings | `GET /settings` (read-only) |
| Commit triggers | `POST /commit-trigger`, `GET /commit-triggers`, `GET /commit-triggers/:id` |

Request and response details: README, *AI QA Agent*.

## 7. Agent workflow

```
 Start (feature)
   1 Analyse feature ─▶ 2 Generate test cases ─▶ 3 Approve test cases  ⏸ waits for a person
   ─▶ 4 Generate automation ─▶ 5 Validate ─▶ 6 Approve destructive tests ⏸ waits for a person
   ─▶ 7 Execute (live progress) ─▶ 8 Collect evidence ─▶ 9 Analyse failures
   ─▶ 10 Prepare defects (proposes; never creates) ─▶ 11 Execution report ─▶ 12 Store history ─▶ Completed
```

- **Progress:** each stage is stored with status, message, attempts and times; the Live Execution Monitor
  polls it and shows each test while Playwright runs (from a fixed progress reporter).
- **Cancellation:** at any stage; a running test run is cancelled too and nothing is recorded as passed.
- **Retries:** a failed stage can be retried from where it stopped.
- **Recovery:** an agent run left working when the backend stopped becomes *Interrupted* and can be resumed;
  a test run that already produced results is reused, not repeated.
- **Limits:** one agent run works at a time; one open agent run per feature; at most 20 test cases automated
  and 10 failures analysed per agent run.
- **Intelligence:** test generation receives the feature's earlier results and reported bugs, labelled as
  unverified history. Failure analysis may only cite evidence that was recorded; ungrounded claims are
  removed and lower the confidence.

## 8–12. Examples from a real execution

The examples below are copied from the test database after the automated regression of 10 December 2026
(agent run `AGENT-005`, test run `RUN-038`, API test QA-A13). **Playwright, Chromium, the QA instance and
the database were real; the AI was the project's fake Gemini server** (`tests/mocks/fakeGeminiServer.js`),
so the wording of test cases and analyses is mock text. The `[mock:…]` tags in titles tell the fake AI how
to answer. See *Known limitations* about real Gemini.

### 8. Test case

`TC_AGENT_415`, generated for feature `FEAT-241` and approved by a person:

| Field | Value |
|---|---|
| Title | Verify AC-1: Dashboard loads |
| Scenario / type | functional · ui |
| Priority / severity | high · medium |
| Requirement references | AC-1 |
| Preconditions | The application is running · The tester is on the home page |
| Test data | email = `user@example.test` |
| Steps | 1. Open the Agent end to end page · 2. Perform: Verify AC-1: Dashboard loads · 3. Observe the result |
| Expected result | Verify AC-1: Dashboard loads behaves as the requirement states. |
| Automation | automatable · status approved · version 1 |

### 9. Generated automation script

The AI returned a four-step plan; BugSnap validated it against the QA instance's real page and compiled
it. Fixed header and evidence hooks omitted (download the full file with
`GET /api/qa-agent/test-cases/:id/automation/script.ts`):

```ts
// Compiled by BugSnap from a validated step plan; the AI does not write this code.
test("TC_AGENT_415: Verify AC-1: Dashboard loads", async ({ page, request }) => {
  let response: APIResponse | undefined;
  await test.step("1. Open the dashboard", async () => {
    await page.goto("/");
  });
  await test.step("2. The dashboard heading is shown", async () => {
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  });
  await test.step("3. Call the health API", async () => {
    response = await request.fetch(API + "/api/health", { method: "GET" });
    expect(response.status(), "GET /api/health status").toBe(200);
  });
  await test.step("4. The API reports ok", async () => {
    expect(await response!.text()).toContain("\"status\":\"ok\"");
  });
});
```

Every script also records browser errors and failed requests, and on failure attaches a full-page
screenshot with password fields, `[data-sensitive]` elements and card fields masked.

### 10. Execution results

The agent's own record of `AGENT-005`, stage by stage:

| Stage | Message (verbatim) |
|---|---|
| Analyse | FEAT-241 Agent end to end: risk medium, 3 acceptance criteria, 0 changed files, 0 pages and 0 APIs affected. |
| Generate | The AI designed 4 scenarios and 4 new test cases. |
| Approve | 3 approved test cases selected (1 manual-only). |
| Automate | Generated automation for 3 test cases: 3 validated, 0 failed validation, 0 not automatable. |
| Validate | 3 tests ready to run. |
| Approve destructive | 0 approved; 1 test not approved and left out (TC_AGENT_416). |
| Execute | RUN-038 failed: 1 passed, 1 failed, 0 could not run, 0 skipped. |
| Evidence | 2 results stored: 1 masked screenshot, 1 trace, 0 browser errors and 0 failed requests recorded. |
| Analyse failures | Analysed 1 of 1 failure. |
| Prepare defects | 1 bug ready to create (review and create them on the run page), 0 already reported, 0 failures not classified as a product defect. No bug was created automatically. |
| Report | Not ready: … 1 passed, 1 failed, 0 skipped, 0 not run. Pass rate 50%, execution coverage 100%. |
| History | RUN-038 is in the execution history; the dashboard and reports include it. |

(The analyse message read "3 acceptance criterions" in this run; the wording was fixed afterwards.)

`RUN-038` as stored: Chromium (headless), 2 workers, database `bugsnap_ai_qa_run_test`, build
`feature/qa-agent` @ `f2a94e2` + 58 uncommitted changes, started 10:28:47, finished 10:29:11 (UTC).

| Test case | Result | Duration | Steps |
|---|---|---|---|
| TC_AGENT_415 | passed | 10.7 s | 4 of 4 passed |
| TC_AGENT_417 | failed at step 5 "A heading that does not exist" | 16.5 s | 4 passed, step 5: `expect(locator).toBeVisible() failed … getByRole('heading', { name: 'This heading does not exist', exact: true }) … element(s) not found` |

The data-changing test `TC_AGENT_416` was not approved, so it was not run. It is not counted as passed or
failed.

### 11. Screenshots and traces

For the failed test the run stored two artifacts in its run folder (under `QA_AGENT_WORK_DIR`, default
`backend/.qa-agent/`, which git ignores):

| Artifact | Type | Masked |
|---|---|---|
| `…/attachments/screenshot-….png` | image/png, full page | Yes: passwords, `[data-sensitive]`, card fields |
| `…/trace.zip` | application/zip | **No**. It contains only the QA instance's test data. Open it with `npx playwright show-trace <file>` |

Both are served by `GET /api/qa-agent/runs/:id/results/:resultId/artifacts/:index` (the trace as a download
named `TC_AGENT_417-trace.zip`). Passed tests keep neither. Traces can be switched off with
`QA_AGENT_TRACES=off`.

### 12. Defect report examples

**Failure analysis** (stored in `qa_failure_analyses`, prompt `qa-failure-analysis-v1`):

| Field | Value |
|---|---|
| Classification / confidence | product_defect · medium |
| Evidence (each fact cites a recorded source) | *failed_step:* The test failed at 5. A heading that does not exist. · *error:* Error: expect(locator).toBeVisible() failed · *test_case:* Expected: … behaves as the requirement states. |
| Possible cause | The expected element or text is not on the page (based on the error message) |
| Rule-based signals | `element-not-found` → product defect; `first-run` → unknown (no history) |
| Redactions | 1 email removed before sending |

**BugSnap bug** created by a person from a failure (from QA-A08, run `RUN-034`). It is an ordinary
capture in *Draft*, with the masked screenshot, so it goes through BugSnap's normal AI report, review and
approval:

```
Title:     TC_DASHBOARD_371 fails: Verify AC-2: Broken check [mock:fail-run]
Page:      http://localhost:5141/  (the QA instance)
Expected:  Verify AC-2: Broken check [mock:fail-run] behaves as the requirement states.
Actual:    Step 5: A heading that does not exist failed. Error: expect(locator).toBeVisible() failed

Found by the BugSnap QA Agent in test run RUN-034 (Isolated QA instance, Chromium (headless)).
Feature: FEAT-217 Dashboard automation
Test case: TC_DASHBOARD_371 (version 1) Verify AC-2: Broken check [mock:fail-run]
Failed at: Step 5: A heading that does not exist
Steps to reproduce: 1. … 2. … 3. …
AI failure analysis (product defect, medium confidence): …
```

The same failure in a later run links to this bug instead of creating another one (QA-A09).

## 13. Dashboard

*AI QA Agent → Overview* shows the quality dashboard (`GET /api/qa-agent/dashboard`):

- **Counts:** features tested, test cases, automated and manual.
- **Results:** passed, failed, skipped and blocked, taken from the latest result of each automated test case.
- **Rates and defects:** pass rate, automation coverage, active and critical defects.
- **Charts:** execution trend, pass/fail distribution, automation coverage, feature coverage, defect
  severity and build comparison.

Each chart has a hover/focus readout and a table view. The charts are plain React and CSS (no chart
library), in `components/qa/QaCharts.jsx`.

The **Live Execution Monitor** shows each agent run's stages and the per-test state while Playwright runs.
**Defect Analysis** lists every failure with its classification and bug.

## 14. Report export

Each finished run has an execution report (`/qa-agent/runs/:id/report`) with 16 sections. It is built only
from stored data, with no AI, and its verdict comes from fixed rules. It can be downloaded as:

| Format | Endpoint | Notes |
|---|---|---|
| PDF | `GET /runs/:id/report.pdf` | pdfkit, page numbers |
| Excel | `GET /runs/:id/report.xlsx` | Sheets: Summary, Test Cases, Defects, Failure Analysis, Risks & Recommendations |
| HTML | `GET /runs/:id/report.html` | Self-contained, no scripts, served with a sandboxing CSP |
| JSON | `GET /runs/:id/report.json` | `format: bugsnap-qa-execution-report` |

Test cases export separately as CSV and Excel (`GET /test-cases/export.csv|xlsx`, with the current filters).
CSV cells that look like formulas are neutralised.

## 15. Validation results

**Regression:** `npx playwright test` on 10 December 2026 gave **490 passed, 3 skipped, 0 failed** (493 tests,
6.9 min). It covers all projects: unit, api, db, e2e-chromium, jira and flowpilot, so all existing BugSnap
tests ran too. The 3 skipped tests are in `tests/e2e/real-sites.spec.js`. They visit public websites and only
run with `BUGSNAP_NETWORK_TESTS=1`. After that run, two wording fixes were made (sections 10 and 12). Their
suites were re-run: `qaAutomation.spec.js` and `qaExecutionReport.spec.js`, 19 passed.

**How the evidence was produced:**
- Playwright, Chromium, PostgreSQL and the isolated QA instance are real in every test.
- The AI is the fake Gemini server, so the tests are repeatable and cost nothing.
- Test IDs below refer to these files:
  - `QF-A`: `tests/api/qaFeatures.spec.js`
  - `QT-A`: `tests/api/qaTestCases.spec.js`
  - `QA-A`: `tests/api/qaAutomation.spec.js`
  - `QE`: `tests/e2e/qaAgent.spec.js`
  - `QR-U`: `tests/unit/qaExecutionReport.spec.js`
  - `QP-U`: `tests/unit/qaStepPlan.spec.js`
  - `QG-U`: `tests/unit/qaTestGenerator.spec.js`
  - Two unit files both use `QF-U`, so they are cited with their file name.

| # | Criterion | Status | Evidence | Main files | Remaining issues |
|---|---|---|---|---|---|
| 1 | Existing application still works | Met | Every existing suite passes (captures, dashboard, reports, AI, Jira, FlowPilot, extension, visual). One existing locator in `tests/jira/ui.spec.js` was made exact, because the new "Agent Settings" link also matched "Settings" | additive changes only (section 4) | — |
| 2 | New navigation | Met | `navigation.spec.js` N-01 (exactly 16 sidebar items, 11 of them AI QA Agent pages) and N-02 (each link opens its page); QE-01, QE-11, QE-12 check the active item | `constants/navigation.js`, `App.jsx` | — |
| 3 | Feature detection | Met | QF-A01–A11 (commit, branch comparison, file list, refusal of facts sent by the client, path traversal); `qaFeatureAnalyzer.spec.js` (git parsing, impact, risk); QE-02–QE-06 | `qa-agent/git`, `featureAnalyzer`, `qaFeatureService.js` | Impact is static import analysis: it can over- or under-include |
| 4 | Test case generation | Met (fake AI) | QT-A01–A06 (drafts, duplicates skipped, invented references removed, AI failures save nothing, redaction, data markers); QG-U01–U11; QE-07, QE-08; QA-A13 (history in the prompt) | `qa-agent/testGenerator`, `qaTestCaseService.js` | The quality of real Gemini output is not measured by tests |
| 5 | Test case editing | Met | QT-A07–A10 (versions, approval rules, regeneration); QE-09, QE-10 | `qaTestCaseService.js`, `TestCaseFields.jsx` | — |
| 6 | Automation generation | Met (fake AI) | QA-A01 (only approved cases, plans built from real page snapshots, failed validation and not-automatable recorded), QA-A03 (edited case cannot run an old script), QA-A05; QP-U01–U06 (no code injection, no leaving the app) | `qa-agent/automation`, `qaAutomationService.js` | Step-plan language covers common UI/API checks only |
| 7 | Actual Playwright execution | Met | QA-A02, QA-A13, QE-11, QE-12: real Chromium runs on the QA instance; the data-changing test only changes the QA database | `qa-agent/runner`, `qa-agent/environment`, `qaExecutionService.js` | — |
| 8 | Passed results | Met | QA-A02: passed result with 4 steps and real durations, no artifacts; QE-11 counts | as 7 | — |
| 9 | Failed results | Met | QA-A02: failed step 5, Playwright's error, totals; QA-A04 cancel records nothing as passed; QE-11 | as 7 | — |
| 10 | Screenshot capture | Met | QA-A02 (PNG served), QE-11 (image renders), masking in the compiled hooks (QP-U01) | compiled script hooks, `playwrightRunner.js` | Masking covers password, `[data-sensitive]` and card fields only |
| 11 | Trace capture | Met | QA-A10 (failed result has a trace; zip download; report says "Recorded for failed tests only … NOT masked"), QA-A13 ("1 trace"), QR-U06 (`retain-on-failure` / `off`), QE-11 (download link) | `playwrightRunner.js`, `qaExecutionService.js`, `executionReport.js` | Traces are not masked (the user decided this; the reports say so) |
| 12 | Failure analysis | Met (fake AI) | QA-A07 (grounded in recorded evidence), QA-A09 (test issue; an invalid AI answer saves nothing); `qaFailureAnalysis.spec.js` QF-U01–U05 (ungrounded facts removed, confidence lowered) | `qa-agent/failureAnalysis`, `qaFailureService.js` | — |
| 13 | Defect creation | Met | QA-A08 (normal BugSnap capture, once), QA-A09 (duplicate linked; non-defects need an override); QA-A13 (agent proposes, never creates) | `qaFailureService.js` | Severity and priority come from BugSnap's later review |
| 14 | Report generation | Met | QR-U01–U04 (formulas, verdicts, comparison), QA-A10, QA-A11, QE-11 | `qa-agent/reports`, `qaReportService.js` | — |
| 15 | PDF export | Met | QA-A10 (`%PDF-`, filename), QR-U05 (content), QE-11 (download) | `renderPdf.js` | — |
| 16 | Excel export | Met | QA-A10 (`PK` zip), QR-U05 (sheets and cells read back with ExcelJS), QT-A11 (test case export) | `renderXlsx.js`, `testCaseExport.js` | — |
| 17 | Execution history | Met | QA-A11 (history, build, comparison), QR-U04, QE-11 (history page, compare) | `qa-agent/history`, `QaHistoryPage.jsx` | — |
| 18 | Error handling | Met | 400/404/409/502/503 paths: QF-A06, QF-A07, QF-A10, QT-A04, QT-A05, QT-A10, QA-A05, QA-A12, QA-A13 (409s for the wrong state), QE-08 | validators, services | — |
| 19 | Database persistence | Met | DB-01 (all QA tables), DB-16 (interrupted agent run recovers; status and finish-time constraints); the QE pages reload stored data | migrations 006–011, repositories | — |
| 20 | Access controls | **Not met** | BugSnap has no login, and the project decided the QA Agent would not add one. Anyone who can reach the backend can use every QA endpoint | — | See *Known limitations* |

### Automatic runs after a commit

A local git **post-commit hook** sends each new commit to the backend, which then runs the related test cases
that are **already approved and automated**, and takes the commit itself through the agent: fully automatically
by default (see *Fully automatic mode* below), or waiting for a person's approvals when that mode is off.

```
 git commit ─▶ post-commit hook ─▶ POST /api/qa-agent/commit-trigger (202, returns at once)
   ─▶ analyse the commit (saved as a feature, source "git commit")
   ─▶ find related features: same changed file, same changed module, same API route, same UI page
   ─▶ pick their approved test cases with validated, current automation that change no data
   ─▶ start a normal run on the isolated QA instance ("Executed by: Commit hook")
   ─▶ result on the overview page (*After each commit*) and under Test Runs
```

- **Install (once per clone):** `npm run qa:hook:install`. It adds a marked block to `.git/hooks/post-commit`
  before the hook's final `exit` line. Other tools' commands in the same hook (for example FlowPilot) are kept,
  and `core.hooksPath` is not changed. Running it again changes nothing. `npm run qa:hook:uninstall` removes
  only this block.
- **The hook never blocks or fails a commit.** It waits at most 3 s for the backend, prints one line, and
  always exits with 0. If the backend is not running, the commit is simply not tested.
- **Skipped:** during a rebase, cherry-pick, merge or revert, and when `BUGSNAP_SKIP_QA=1` is set.
  `BUGSNAP_QA_URL` changes the backend address (default `http://localhost:5000`). `QA_COMMIT_TRIGGER_ENABLED=false`
  in `backend/.env` makes the backend ignore commits.
- **Why "related" needs a strong signal:** depending on the same code is not enough. In a larger change, that
  would select almost every test. The catch-all modules *Database · migrations* and *Frontend · build
  configuration* do not count.
- **What is not run, and why it is listed:** test cases without validated automation, automation made from an
  older version, manual-only cases, and cases that change data or are destructive. Those still need a person
  to approve them for a run. More than 50 related cases are cut at 50. Draft test cases are ignored.
- **New test cases come from the commit message, and only from it.** The commit's feature gets the message
  body as its description. If the body has an `Acceptance:` section (also `Acceptance criteria:` or `AC:`),
  its items become the acceptance criteria, and the agent is started for the feature:

  ```
  feat: export bugs as CSV

  Adds an export button to the Bugs page.

  Acceptance:
  - The Bugs page has an "Export CSV" button
  - The file has one row per bug with its ID, title and status
  ```

  The agent generates **draft** test cases from those criteria, then waits (*Waiting for you*). Approve them
  in the Test Case Repository and press *Continue* in the Live Execution Monitor. The agent then automates and
  validates them, asks again for any data-changing test, runs them on the QA instance, analyses failures, and
  writes the execution report (PDF, Excel, HTML, JSON) and history.

  Items may start with `-`, `*`, `1.`, `2)` or a checkbox. Indented lines continue the item. The section ends
  at a blank line followed by text, or at another `Heading:`. Git trailers (`Co-Authored-By:`…) are ignored.
  At most 50 criteria of 1000 characters each are kept.

  A commit without such a section starts no agent run and gets no test cases; nothing is guessed from the
  code. Its feature appears under *Features* with its missing requirements flagged. If another agent run is
  working, the commit's run starts when that one pauses or finishes (up to 30 minutes). If it cannot start,
  the reason is shown on the commit, and it can be started from the Live Execution Monitor.
- **One commit at a time,** in the order received. If another run is using the QA instance, the commit waits
  (status *Waiting*) and retries every 15 s for up to 30 minutes. The same commit sent twice is processed once.
- **Backend restart:** commits still being processed are marked *Failed* with a message. Their tests can be
  started again from the dashboard.

Statuses: `received` → `analysing` → (`waiting`) → `running` → `completed`, or `no_related_tests`,
`skipped` (the commit changes no files) or `failed` (with the reason). These are the related tests; the
commit's own agent run has its own status (*New test cases* column, Live Execution Monitor).

### Fully automatic mode (`QA_AGENT_AUTONOMOUS`, on by default)

For commits, the agent detects the change, works out its requirements, generates test cases, creates and runs
Playwright automation, identifies defects and writes the execution report **without a person**:

```
 commit ─▶ feature (changed files, modules, APIs, pages, risk)
   ─▶ agent run (Fully automatic):
        requirements: the "Acceptance:" section of the message, or else stage "infer": INFERRED BY THE AI from the diff
   ─▶ generate test cases ─▶ approved by the agent ─▶ automate + validate
   ─▶ data-changing tests approved by the agent (isolated QA instance only) ─▶ execute
   ─▶ evidence ─▶ AI failure analysis ─▶ bugs created for product defects ─▶ report ─▶ history
```

What the agent decides on its own, and how it is recorded:

| Decision | Done by the agent | Recorded as |
|---|---|---|
| Requirements | From the commit's `Acceptance:` section, or inferred by the AI from the commit message and diff | Feature `requirementsSource`: `commit_message` or `ai_inferred`; inferred requirements start with "AI-inferred from commit …, not verified by a person", stay listed under *Needs review*, and the feature page shows a warning |
| Test case approval | All generated drafts | `approvedBy: "agent"` ("Approved by agent" badge); "needs review" flags are kept, not cleared |
| Data-changing / destructive tests | Approved for the run | The isolated QA instance only (`bugsnap_ai_qa_run`, emptied before every run); your data is never touched |
| Bugs | Created for failures the analysis classifies as **product defect**; the same failure links to its existing bug | `createdBy: "agent"`; bugs are BugSnap drafts, never sent to Jira or FlowPilot. "Unknown" failures are left for a person, test issues and environment problems never become bugs |
| Report | Written as for any run | Its risks say which requirements were AI-inferred and how many cases the agent approved; it recommends reviewing the bugs the agent created |

Things to know:
- **The changed source code is sent to the AI provider (Gemini)** when the message has no `Acceptance:` section:
  the commit message and the diff, size-limited (4,000 characters per file, 30,000 in total), redacted, and
  without `.env`, key/certificate, "secret"/"credential", lock, binary and build files.
- **Inferred requirements describe what the code does,** as read by the AI. Passing tests built from them show that
  the code behaves as the AI understood it, not that it does what was intended. Confirm or correct them on the
  feature page; an edit by a person makes them the person's (`requirementsSource: person`).
- A change with nothing a user or API client could observe (refactoring, tests, docs) gets no criteria; the
  agent run's "infer" stage says why, and its other stages are skipped.
- **AI rate limit or used-up daily quota:** the run does not fail. It waits (status *Waiting for AI quota*,
  `waitingFor: { stage, reason: "ai_quota", resumeAt, since }`) for as long as Gemini asks (its `RetryInfo`
  delay, or one minute) and then resumes from the same stage by itself, keeping what was done (for example
  failure analyses already made). The wait is stored in the database: after a backend restart the timer is
  set again. *Continue* on the monitor page means *Try now*. When the AI refuses for longer than
  `QA_AGENT_AI_QUOTA_MAX_WAIT_MS` without progress (default 25 hours), the run fails with that reason and can
  be retried. Gemini's free tier allows few requests per day (20 for `gemini-3-flash-preview` when this was
  tested), and each commit needs about 3 to 13, so on the free tier expect waits.
- If the AI is not configured or fails for another reason, the agent run fails at that stage (the reason is on
  the monitor page; *Retry from the failed stage*); related tests still run.
- If the QA instance is busy, the agent waits (up to 30 minutes) instead of failing.
- Each such commit costs AI requests: inference, generation, automation plans and failure analyses.
- Agent runs started from the dashboard are unchanged: they still wait for a person's approvals.
- `QA_AGENT_AUTONOMOUS=false` in `backend/.env` turns it off. Commits then only run related approved tests, and an
  `Acceptance:` section starts an agent run that waits for a person (see above).

## 16. Known limitations

- **No access control.** BugSnap has no users or login, and the QA Agent does not add one, by the project's
  decision. Keep the backend on localhost or behind a trusted network.
- **Real Gemini was not exercised by the automated tests.** They use the fake Gemini server for repeatable
  results. The prompts, response schemas and validation are the ones real Gemini receives, but the quality
  of real test cases, step plans and analyses has not been measured. Each real use costs AI requests.
  Every response schema is checked once against real Gemini (`gemini-3-flash-preview`): Gemini refuses
  schemas with many nested `maxItems`/`maxLength` limits ("too many states for serving") and empty enum
  values, so the schemas state their limits in the field descriptions, use `none` for "not applicable", and
  the validators enforce the limits. A rejected request is logged with the provider's reason. QA Agent AI
  calls may take up to `QA_AGENT_AI_TIMEOUT_MS` (default 5 minutes).
- **Step plans, not free code.** Automation is limited to the step-plan actions (navigation, clicks, filling
  fields, visibility and text checks, API requests). Tests that need email, SMS, files, other sites or
  visual judgement are marked manual.
- **Single target.** The agent tests this repository (`QA_AGENT_REPO_DIR`) on one isolated QA instance.
  Other applications or remote environments are not supported.
- **One at a time.** One agent run works at a time and one test run executes at a time. Runs are limited to
  50 test cases, 20 automated test cases per agent run and 10 analysed failures.
- **Traces are not masked.** They are recorded for failed tests only, and can be switched off.
- **Static impact analysis.** Relative imports and Express routes are read from source. Dynamic imports and
  runtime wiring are not followed.
- **Blocked is always 0.** Test cases that are not ready are refused before the run, so none are reported
  as blocked.
- **Polling, not push.** The monitor refreshes every 1.5 s.
- **Commit triggers are local only.** The hook works for commits made on this computer while the backend runs.
  Commits pushed from other machines, and CI, are not watched.
- **Fully automatic mode trusts the AI.** Inferred requirements, agent approvals and agent-created bugs are not
  reviewed by anyone. They are labelled everywhere, but their quality with real Gemini has not been measured
  (the automated tests use the fake Gemini server).
- **Retention.** Run folders, screenshots and traces stay on disk until deleted by hand.

## 17. How to run the agent

1. **Prerequisites (once):**
   - Run `npm run install:all`.
   - Run `npm run db:setup`, which creates BugSnap's PostgreSQL databases, including `bugsnap_ai_qa_run`.
   - Run `npm run db:migrate`.
   - Run `npx playwright install chromium`.
2. **Configuration:** in `backend/.env`, set `GEMINI_API_KEY` (and the model) for AI features. The
   `QA_AGENT_*` defaults in `backend/.env.example` work as they are. The isolated instance uses ports
   5120/5121 and database `bugsnap_ai_qa_run`. To change a setting, edit `.env` and restart; the Agent
   Settings page only shows the current values.
3. **Start BugSnap:** `npm run dev:backend` and `npm run dev:frontend`, then open the dashboard.
4. **Add a feature:** *AI QA Agent → New Features*. Enter it by hand or detect it from git, and include
   acceptance criteria.
5. **Run the agent:** *Live Execution Monitor* → choose the feature → *Start the agent*. When it waits:
   - Approve the drafts in the Test Case Repository and press *Continue*.
   - Tick the destructive tests you allow and press *Continue*.

   The first run starts the isolated QA instance, which takes up to 2 minutes.
6. **Review:**
   - **Run page:** results, screenshots and traces. Create bugs for real defects here.
   - **Execution report:** PDF, Excel, HTML or JSON.
   - **Execution History:** compare builds.
   - **Defect Analysis:** all failures.

Each step can also be done by hand: *Generate Test Cases*, *Automation*, *Test Runs*.

**Tests:** `npx playwright test` runs everything. The QA suites start their own QA instances on ports
5140–5143 with separate test databases; they never touch your data.
