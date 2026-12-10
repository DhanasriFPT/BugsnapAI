-- AI QA Agent, phase 6: orchestrated agent runs ("jobs").
--
-- One job takes one feature through the whole workflow: analyse → generate test cases → (wait for a
-- person to approve them) → generate and validate automation → (wait for approval of destructive
-- tests) → execute → collect evidence → analyse failures → prepare defects → report → history.
-- Its stages and their progress are stored, so a job can be followed live, cancelled, retried from the
-- failed stage and resumed after the backend restarts. The job only coordinates: test cases, scripts,
-- runs, analyses and bugs are stored in their own tables, exactly as when people do each step by hand.

CREATE TABLE qa_agent_jobs (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            integer       GENERATED ALWAYS AS IDENTITY UNIQUE,
  job_key        text          GENERATED ALWAYS AS ('AGENT-' || lpad(seq::text, 3, '0')) STORED,
  feature_id     uuid          REFERENCES qa_features (id) ON DELETE SET NULL,
  -- running → (waiting ↔ running)* → completed | failed | cancelled | interrupted
  status         varchar(12)   NOT NULL DEFAULT 'running',
  current_stage  varchar(30)   NOT NULL DEFAULT '',
  -- [{ key, label, status, startedAt, finishedAt, message, attempts, details }]
  stages         jsonb         NOT NULL DEFAULT '[]',
  -- What the person chose when starting: executedBy, generate, analyseFailures.
  options        jsonb         NOT NULL DEFAULT '{}',
  -- What a waiting stage needs from a person (test cases to approve, destructive tests to approve).
  waiting_for    jsonb,
  test_case_ids  jsonb         NOT NULL DEFAULT '[]',
  run_id         uuid          REFERENCES qa_execution_runs (id) ON DELETE SET NULL,
  error_message  text          NOT NULL DEFAULT '',
  created_at     timestamptz   NOT NULL DEFAULT now(),
  updated_at     timestamptz   NOT NULL DEFAULT now(),
  finished_at    timestamptz,

  CONSTRAINT qa_agent_jobs_status_check CHECK (status IN ('running', 'waiting', 'completed', 'failed', 'cancelled', 'interrupted')),
  CONSTRAINT qa_agent_jobs_stages_array CHECK (jsonb_typeof(stages) = 'array'),
  CONSTRAINT qa_agent_jobs_finished_check CHECK (status IN ('running', 'waiting', 'interrupted', 'failed') OR finished_at IS NOT NULL)
);

CREATE INDEX qa_agent_jobs_created_idx ON qa_agent_jobs (created_at DESC);
CREATE INDEX qa_agent_jobs_feature_idx ON qa_agent_jobs (feature_id);
