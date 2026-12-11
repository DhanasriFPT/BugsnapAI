-- AI QA Agent: a commit whose message has an "Acceptance:" section also starts an agent run for the
-- commit's feature. The agent generates DRAFT test cases from those criteria and waits for a person to
-- approve them; only then are they automated, run and reported. Additive only: two new columns.

ALTER TABLE qa_commit_triggers
  -- The agent run started for this commit's feature (null: no acceptance criteria, or it could not start).
  ADD COLUMN agent_job_id uuid REFERENCES qa_agent_jobs (id) ON DELETE SET NULL,
  -- What happened to the agent part: started, not started and why, or empty when not applicable.
  ADD COLUMN agent_note   text NOT NULL DEFAULT '';
