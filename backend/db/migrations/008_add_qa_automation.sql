-- Migration 008: AI QA Agent, phase 3 — automation scripts and real test execution.
--
--   qa_automation_scripts   one current script per test case. The AI returns a STEP PLAN (validated
--                           JSON); BugSnap compiles it into a Playwright TypeScript file. AI-written
--                           code is never executed. The script remembers which test case version it
--                           was made from, so an edited test case is never run with an old script.
--   qa_execution_runs       one row per run of the generated tests against the isolated QA instance.
--   qa_execution_results    one row per test case in a run, exactly as Playwright reported it.
--
-- Nothing in this migration changes an existing table.

CREATE TABLE qa_automation_scripts (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  test_case_id         uuid          NOT NULL UNIQUE REFERENCES qa_test_cases (id) ON DELETE CASCADE,
  test_case_version    integer       NOT NULL,
  -- validated: the plan passed every check and Playwright loaded the compiled file.
  -- failed_validation: the plan or the compiled file was rejected (see validation_errors).
  -- not_automatable: the AI said the supported steps cannot express this test (see reason).
  status               varchar(20)   NOT NULL,
  plan                 jsonb,
  code                 text,
  -- The plan changes shared data (POST/PUT/PATCH/DELETE API calls): needs approval before running.
  mutating             boolean       NOT NULL DEFAULT false,
  reason               text          NOT NULL DEFAULT '',
  validation_errors    jsonb         NOT NULL DEFAULT '[]',
  pages_inspected      jsonb         NOT NULL DEFAULT '[]',
  model                varchar(100),
  prompt_version       varchar(50),
  usage                jsonb,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  updated_at           timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT qa_automation_scripts_status_check CHECK (status IN ('validated', 'failed_validation', 'not_automatable')),
  CONSTRAINT qa_automation_scripts_validated_check CHECK (status <> 'validated' OR (plan IS NOT NULL AND code IS NOT NULL)),
  CONSTRAINT qa_automation_scripts_errors_array CHECK (jsonb_typeof(validation_errors) = 'array')
);

CREATE TRIGGER qa_automation_scripts_set_updated_at
  BEFORE UPDATE ON qa_automation_scripts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE qa_execution_runs (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                  integer       GENERATED ALWAYS AS IDENTITY UNIQUE,
  run_key              text          GENERATED ALWAYS AS ('RUN-' || lpad(seq::text, 3, '0')) STORED,
  -- queued → starting (QA instance) → running (Playwright) → passed | failed | error | cancelled
  status               varchar(12)   NOT NULL DEFAULT 'queued',
  executed_by          varchar(100)  NOT NULL DEFAULT '',
  -- Where it ran: QA instance URLs and database, browser, limits. Never secrets.
  environment          jsonb         NOT NULL DEFAULT '{}',
  test_case_ids        jsonb         NOT NULL DEFAULT '[]',
  -- Destructive / data-changing test cases a person approved for this run.
  approved_destructive jsonb         NOT NULL DEFAULT '[]',
  total                integer       NOT NULL DEFAULT 0,
  passed               integer       NOT NULL DEFAULT 0,
  failed               integer       NOT NULL DEFAULT 0,
  skipped              integer       NOT NULL DEFAULT 0,
  errors               integer       NOT NULL DEFAULT 0,
  error_message        text          NOT NULL DEFAULT '',
  -- Last part of the runner's output, redacted (for diagnosing runner problems).
  log                  text          NOT NULL DEFAULT '',
  created_at           timestamptz   NOT NULL DEFAULT now(),
  started_at           timestamptz,
  finished_at          timestamptz,

  CONSTRAINT qa_execution_runs_status_check CHECK (status IN ('queued', 'starting', 'running', 'passed', 'failed', 'error', 'cancelled')),
  CONSTRAINT qa_execution_runs_finished_check CHECK (status IN ('queued', 'starting', 'running') OR finished_at IS NOT NULL),
  CONSTRAINT qa_execution_runs_ids_array CHECK (jsonb_typeof(test_case_ids) = 'array')
);

CREATE INDEX qa_execution_runs_created_idx ON qa_execution_runs (created_at DESC);

CREATE TABLE qa_execution_results (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id               uuid          NOT NULL REFERENCES qa_execution_runs (id) ON DELETE CASCADE,
  -- Kept when the test case is deleted later: results are history.
  test_case_id         uuid          REFERENCES qa_test_cases (id) ON DELETE SET NULL,
  case_key             text          NOT NULL,
  title                text          NOT NULL,
  test_case_version    integer       NOT NULL,
  status               varchar(12)   NOT NULL,
  duration_ms          integer       NOT NULL DEFAULT 0,
  error_message        text          NOT NULL DEFAULT '',
  -- The plan step that failed (1-based), and its description.
  failed_step          integer,
  failed_step_title    text          NOT NULL DEFAULT '',
  steps                jsonb         NOT NULL DEFAULT '[]',
  -- Files saved by the run (masked failure screenshot), relative to the run folder.
  artifacts            jsonb         NOT NULL DEFAULT '[]',
  created_at           timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT qa_execution_results_status_check CHECK (status IN ('passed', 'failed', 'timed_out', 'skipped', 'error')),
  CONSTRAINT qa_execution_results_unique UNIQUE (run_id, case_key)
);

CREATE INDEX qa_execution_results_case_idx ON qa_execution_results (test_case_id, created_at DESC);
