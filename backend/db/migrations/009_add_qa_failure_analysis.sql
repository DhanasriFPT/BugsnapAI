-- Migration 009: AI QA Agent, phase 4 — failure analysis and defects.
--
--   qa_execution_results  + what the browser saw when a test failed: the page address and title,
--                           JavaScript errors and failed network requests (all redacted).
--   qa_failure_analyses   one AI analysis per failed result: is it a product defect, a test problem,
--                         test data, the environment, or flaky? Grounded in the recorded evidence;
--                         the deterministic signals it was given are stored with it.
--   qa_defects            links a failed result to the BugSnap bug (capture) created from it, so the
--                         defect follows the normal report → review → approve → export workflow.
--
-- Only tables added by the QA Agent change; no existing BugSnap table changes.

ALTER TABLE qa_execution_results
  ADD COLUMN page_url        text   NOT NULL DEFAULT '',
  ADD COLUMN page_title      text   NOT NULL DEFAULT '',
  ADD COLUMN console_errors  jsonb  NOT NULL DEFAULT '[]',
  ADD COLUMN failed_requests jsonb  NOT NULL DEFAULT '[]';

CREATE TABLE qa_failure_analyses (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id            uuid          NOT NULL UNIQUE REFERENCES qa_execution_results (id) ON DELETE CASCADE,
  -- product_defect | test_issue | test_data | environment | flaky | unknown
  classification       varchar(20)   NOT NULL,
  confidence           varchar(10)   NOT NULL,
  summary              text          NOT NULL,
  -- [{ fact, source }]: only facts found in the evidence.
  evidence             jsonb         NOT NULL DEFAULT '[]',
  -- [{ hypothesis, basedOn }]
  causes               jsonb         NOT NULL DEFAULT '[]',
  recommendation       text          NOT NULL DEFAULT '',
  -- Deterministic signals computed by BugSnap from the result and its history.
  signals              jsonb         NOT NULL DEFAULT '[]',
  model                varchar(100),
  prompt_version       varchar(50),
  usage                jsonb,
  redactions           jsonb         NOT NULL DEFAULT '{}',
  created_at           timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT qa_failure_analyses_classification_check CHECK (classification IN ('product_defect', 'test_issue', 'test_data', 'environment', 'flaky', 'unknown')),
  CONSTRAINT qa_failure_analyses_confidence_check CHECK (confidence IN ('low', 'medium', 'high'))
);

CREATE TABLE qa_defects (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id            uuid          NOT NULL UNIQUE REFERENCES qa_execution_results (id) ON DELETE CASCADE,
  test_case_id         uuid          REFERENCES qa_test_cases (id) ON DELETE SET NULL,
  -- Deleting the bug in BugSnap removes the link, not the test result.
  capture_id           uuid          NOT NULL REFERENCES captures (id) ON DELETE CASCADE,
  -- Same test case + failed step + error: the same defect (used to avoid duplicate bugs).
  signature            text          NOT NULL,
  -- true when this result was linked to a bug created earlier for the same failure.
  linked_existing      boolean       NOT NULL DEFAULT false,
  created_at           timestamptz   NOT NULL DEFAULT now()
);

CREATE INDEX qa_defects_signature_idx ON qa_defects (test_case_id, signature);
CREATE INDEX qa_defects_capture_idx ON qa_defects (capture_id);
