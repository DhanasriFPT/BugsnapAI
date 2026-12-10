-- AI QA Agent: automatic test runs when a commit is made.
--
-- The git post-commit hook (scripts/qa-commit-trigger.js, installed with `npm run qa:hook:install`)
-- sends each new commit to the backend. For every commit one row is stored here: the commit is
-- analysed as a QA feature (source git_commit), the APPROVED, validated, non-destructive test cases
-- of features that touch the same files, modules, APIs or pages are selected, and they are run as a
-- normal test run. Nothing unreviewed runs: new test cases still need a person (requirements, then
-- generation and approval), and data-changing tests are never run automatically.

CREATE TABLE qa_commit_triggers (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              integer       GENERATED ALWAYS AS IDENTITY UNIQUE,
  trigger_key      text          GENERATED ALWAYS AS ('COMMIT-' || lpad(seq::text, 3, '0')) STORED,
  -- Full SHA-1 commit ID; each commit is handled once.
  commit_sha       varchar(40)   NOT NULL UNIQUE CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  short_sha        varchar(12)   NOT NULL DEFAULT '',
  subject          varchar(300)  NOT NULL DEFAULT '',
  branch           varchar(200)  NOT NULL DEFAULT '',
  -- received → analysing → (waiting for another run)? → running → completed
  --          | no_related_tests | skipped | failed
  status           varchar(20)   NOT NULL DEFAULT 'received'
                   CHECK (status IN ('received', 'analysing', 'waiting', 'running', 'completed', 'no_related_tests', 'skipped', 'failed')),
  message          text          NOT NULL DEFAULT '',
  feature_id       uuid          REFERENCES qa_features (id) ON DELETE SET NULL,
  run_id           uuid          REFERENCES qa_execution_runs (id) ON DELETE SET NULL,
  -- Why each feature's test cases were chosen: [{ featureId, featureKey, name, reasons: [...] }]
  matched_features jsonb         NOT NULL DEFAULT '[]',
  -- The selected test cases: [{ id, caseKey }]
  test_cases       jsonb         NOT NULL DEFAULT '[]',
  -- Approved related test cases left out, and why: [{ id, caseKey, reason }]
  left_out         jsonb         NOT NULL DEFAULT '[]',
  created_at       timestamptz   NOT NULL DEFAULT now(),
  updated_at       timestamptz   NOT NULL DEFAULT now(),
  finished_at      timestamptz
);

CREATE INDEX qa_commit_triggers_created_at_idx ON qa_commit_triggers (created_at DESC);
