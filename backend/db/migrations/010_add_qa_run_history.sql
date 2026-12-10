-- AI QA Agent, phase 5: execution reports and history.
--
-- Reports and history must show what was true when a run happened, even after test cases or features
-- are edited or deleted later. So a run records, when it starts:
--   build  the application build that was tested: version, git commit, branch, uncommitted changes
--   scope  the features in the run (with their acceptance criteria) and their test case counts, for
--          automation and requirement coverage
--   test_suite  a readable name for the selection
-- and each result records the test case details a report shows (feature, type, priority, expected result,
-- requirement references). Existing rows keep empty values; reports say "Not recorded" for them.
-- Only columns are added: no existing data changes.

ALTER TABLE qa_execution_runs
  ADD COLUMN build      jsonb         NOT NULL DEFAULT '{}',
  ADD COLUMN scope      jsonb         NOT NULL DEFAULT '{}',
  ADD COLUMN test_suite varchar(200)  NOT NULL DEFAULT '';

ALTER TABLE qa_execution_results
  ADD COLUMN test_case  jsonb;
