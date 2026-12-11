-- Migration 018: Quality Analytics dashboard.
--
--   captures.module                 the application module a bug belongs to, assigned by QA on the
--                                   bug's page. NULL = not assigned yet (the dashboard shows these as
--                                   "Unassigned"; it never guesses a module).
--   capture_reproduction_attempts   one row per attempt to reproduce a bug, recorded by a person
--                                   (manual) or by an automated check. History is never invented: bugs
--                                   captured before this migration simply have no attempts.
--
-- Additive only: one nullable column, one new table, indexes. No existing row changes.

ALTER TABLE captures
  ADD COLUMN module varchar(100),
  ADD CONSTRAINT captures_module_not_blank CHECK (module IS NULL OR btrim(module) <> '');

-- Bugs per module, and the module filter.
CREATE INDEX captures_module_idx ON captures (module);

-- Report approvals per week (only approved reports carry approved_at).
CREATE INDEX reports_approved_at_idx ON reports (approved_at) WHERE approved_at IS NOT NULL;

CREATE TABLE capture_reproduction_attempts (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id    uuid          NOT NULL REFERENCES captures (id) ON DELETE CASCADE,
  -- success | failed are completed attempts; in_progress | inconclusive are not counted in the rate.
  -- ("not attempted" is not stored: it is a bug with no attempt at all.)
  outcome       varchar(20)   NOT NULL,
  -- manual (a person followed the steps) | automated (a script or test did)
  method        varchar(20)   NOT NULL DEFAULT 'manual',
  -- BugSnap AI has no user accounts: a free-text name of who tried, as typed.
  attempted_by  varchar(100)  NOT NULL DEFAULT '',
  attempted_at  timestamptz   NOT NULL DEFAULT now(),
  notes         varchar(2000) NOT NULL DEFAULT '',
  created_at    timestamptz   NOT NULL DEFAULT now(),
  updated_at    timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT capture_reproduction_attempts_outcome_check
    CHECK (outcome IN ('success', 'failed', 'in_progress', 'inconclusive')),
  CONSTRAINT capture_reproduction_attempts_method_check
    CHECK (method IN ('manual', 'automated'))
);

-- A bug's attempts (newest first) and the dashboard's date-range filter.
CREATE INDEX capture_reproduction_attempts_capture_idx ON capture_reproduction_attempts (capture_id, attempted_at DESC);
CREATE INDEX capture_reproduction_attempts_attempted_at_idx ON capture_reproduction_attempts (attempted_at);

CREATE TRIGGER capture_reproduction_attempts_set_updated_at
  BEFORE UPDATE ON capture_reproduction_attempts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
