-- AI QA Agent: CI/CD pipelines (GitHub Actions, see .github/workflows/qa-agent.yml and docs/QA_AGENT.md).
--
--   qa_ci_pipelines   one row per pipeline: the commit and revisions compared, the change classification,
--                     the features it maps to, the tests selected and left out (and why), the runs it
--                     started, failure analyses, defect drafts, quality gate result and an audit log.
--                     origin 'local' = processed by this backend; 'imported' = recorded by a CI runner and
--                     imported from its artifact ("Sync from GitHub").
--   qa_execution_runs gains ci_pipeline_id (the pipeline that started the run) and origin ('ci_import' for
--                     runs recorded by a CI runner). Existing runs keep origin 'local'.
--
-- Additive only: one new table and two new columns with defaults. No existing data changes.

CREATE TABLE qa_ci_pipelines (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              integer       GENERATED ALWAYS AS IDENTITY UNIQUE,
  pipeline_key     text          GENERATED ALWAYS AS ('CI-' || lpad(seq::text, greatest(3, length(seq::text)), '0')) STORED,
  -- The same event delivered twice (retries, re-runs of the same attempt) is processed once.
  idempotency_key  varchar(200)  NOT NULL UNIQUE,
  origin           varchar(10)   NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'imported')),
  provider         varchar(20)   NOT NULL DEFAULT 'github',
  repository       varchar(200)  NOT NULL DEFAULT '',
  event_name       varchar(40)   NOT NULL DEFAULT '',
  trigger          varchar(30)   NOT NULL CHECK (trigger IN ('push', 'pull_request', 'pull_request_update', 'merge_develop', 'merge_main', 'manual', 'nightly', 'local')),
  mode             varchar(20)   NOT NULL CHECK (mode IN ('impacted', 'pull_request', 'integration', 'release', 'full')),
  branch           varchar(200)  NOT NULL DEFAULT '',
  target_branch    varchar(200)  NOT NULL DEFAULT '',
  head_sha         varchar(40)   NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  base_sha         varchar(40)   CHECK (base_sha IS NULL OR base_sha ~ '^[0-9a-f]{40}$'),
  -- How the revisions were compared: { method, baseSha, mergeBase, description }
  compared         jsonb         NOT NULL DEFAULT '{}',
  commit           jsonb         NOT NULL DEFAULT '{}',
  pull_request     jsonb,
  build_version    varchar(100)  NOT NULL DEFAULT '',
  -- CI run: { provider, repository, workflowRunId, runAttempt, runNumber, runUrl, actor }. Never secrets.
  ci               jsonb         NOT NULL DEFAULT '{}',
  status           varchar(12)   NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'running', 'completed', 'failed', 'cancelled')),
  stages           jsonb         NOT NULL DEFAULT '[]',
  change           jsonb         NOT NULL DEFAULT '{}',
  impact           jsonb         NOT NULL DEFAULT '{}',
  selection        jsonb         NOT NULL DEFAULT '{}',
  run_ids          jsonb         NOT NULL DEFAULT '[]',
  failures         jsonb         NOT NULL DEFAULT '[]',
  defects          jsonb         NOT NULL DEFAULT '[]',
  defect_policy    varchar(10)   NOT NULL DEFAULT 'approval' CHECK (defect_policy IN ('draft', 'approval', 'create')),
  -- Results of the previous relevant pipeline, sent by the CI command: { label, executionCoverage, results }
  previous         jsonb,
  gate_status      varchar(10)   CHECK (gate_status IS NULL OR gate_status IN ('PASSED', 'FAILED', 'BLOCKED')),
  gate             jsonb,
  summary          jsonb         NOT NULL DEFAULT '{}',
  publication      jsonb,
  error_message    text          NOT NULL DEFAULT '',
  audit            jsonb         NOT NULL DEFAULT '[]',
  created_at       timestamptz   NOT NULL DEFAULT now(),
  updated_at       timestamptz   NOT NULL DEFAULT now(),
  finished_at      timestamptz,

  CONSTRAINT qa_ci_pipelines_arrays CHECK (jsonb_typeof(stages) = 'array' AND jsonb_typeof(run_ids) = 'array'
    AND jsonb_typeof(failures) = 'array' AND jsonb_typeof(defects) = 'array' AND jsonb_typeof(audit) = 'array'),
  CONSTRAINT qa_ci_pipelines_finished_check CHECK (status IN ('received', 'running') OR finished_at IS NOT NULL)
);

CREATE INDEX qa_ci_pipelines_created_idx ON qa_ci_pipelines (created_at DESC);
CREATE INDEX qa_ci_pipelines_head_idx ON qa_ci_pipelines (head_sha);
CREATE INDEX qa_ci_pipelines_branch_idx ON qa_ci_pipelines (branch, created_at DESC);

CREATE TRIGGER qa_ci_pipelines_set_updated_at
  BEFORE UPDATE ON qa_ci_pipelines
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE qa_execution_runs
  ADD COLUMN ci_pipeline_id uuid REFERENCES qa_ci_pipelines (id) ON DELETE SET NULL,
  ADD COLUMN origin varchar(10) NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'ci_import'));

CREATE INDEX qa_execution_runs_ci_pipeline_idx ON qa_execution_runs (ci_pipeline_id);
