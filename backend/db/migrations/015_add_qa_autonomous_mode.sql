-- AI QA Agent, fully automatic mode for commits (QA_AGENT_AUTONOMOUS). Records who decided what, so
-- reports and the dashboard can tell work a person reviewed from work the agent did on its own.
-- Additive only: three new columns; existing rows keep their meaning.

-- Where a feature's requirements came from: written by a person, taken from the commit message
-- ("Acceptance:" section), or inferred by the AI from the code change (unverified).
ALTER TABLE qa_features
  ADD COLUMN requirements_source varchar(20) NOT NULL DEFAULT 'person'
    CONSTRAINT qa_features_requirements_source_check CHECK (requirements_source IN ('person', 'commit_message', 'ai_inferred'));

-- Who approved a test case: a person (dashboard) or the agent (fully automatic mode).
-- NULL for drafts and for approvals made before this column existed (all of them by a person).
ALTER TABLE qa_test_cases
  ADD COLUMN approved_by varchar(10)
    CONSTRAINT qa_test_cases_approved_by_check CHECK (approved_by IS NULL OR approved_by IN ('person', 'agent'));

-- Who created a bug from a failed test: a person (run page) or the agent (fully automatic mode).
ALTER TABLE qa_defects
  ADD COLUMN created_by varchar(10) NOT NULL DEFAULT 'person'
    CONSTRAINT qa_defects_created_by_check CHECK (created_by IN ('person', 'agent'));
