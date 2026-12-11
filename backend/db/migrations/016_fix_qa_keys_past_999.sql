-- Keys like FEAT-001 were built with lpad(seq, 3, '0'). PostgreSQL's lpad CUTS text that is longer
-- than the width, so number 1000 became FEAT-100 again: a duplicate (feature_key is unique, so the
-- 1000th feature could not be saved; runs, agent runs and commit triggers got repeated labels).
-- Now padded to at least 3 digits and never cut: FEAT-001 ... FEAT-999, FEAT-1000, ...
-- Keys below 1000 keep exactly the same value. No rows are added, changed or removed (the stored
-- generated values are recomputed; PostgreSQL 17 ALTER COLUMN ... SET EXPRESSION).
-- Test case keys (TC_<MODULE>_001) are built in postgresQaTestCaseRepository.js the same way.

ALTER TABLE qa_features
  ALTER COLUMN feature_key SET EXPRESSION AS ('FEAT-' || lpad(seq::text, greatest(3, length(seq::text)), '0'));

ALTER TABLE qa_execution_runs
  ALTER COLUMN run_key SET EXPRESSION AS ('RUN-' || lpad(seq::text, greatest(3, length(seq::text)), '0'));

ALTER TABLE qa_agent_jobs
  ALTER COLUMN job_key SET EXPRESSION AS ('AGENT-' || lpad(seq::text, greatest(3, length(seq::text)), '0'));

ALTER TABLE qa_commit_triggers
  ALTER COLUMN trigger_key SET EXPRESSION AS ('COMMIT-' || lpad(seq::text, greatest(3, length(seq::text)), '0'));
