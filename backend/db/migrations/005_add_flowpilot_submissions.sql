-- Migration 005: FlowPilot (FDETracker) integration (Milestone 9, FlowPilot edition).
--
--   flowpilot_submissions  the link between a report version and the FlowPilot Bug work
--                          item created from it. One row per report (UNIQUE), so a report
--                          can't create two work items.
--
-- Nothing secret is stored here: the FlowPilot account's email and password live only in
-- backend/.env, and its access token only in the backend's memory.
--
-- Status:  pending (FlowPilot request running) → created
--                                               → failed  (FlowPilot said no; retry allowed)
--                                               → unknown (no clear answer; a retry first looks
--                                                          for the work item by its tracking label)
-- The Jira tables of migration 004 are kept unchanged.

CREATE TABLE flowpilot_submissions (
  id                     uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id             uuid          NOT NULL REFERENCES captures (id) ON DELETE CASCADE,
  report_id              uuid          NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  report_version         integer       NOT NULL,
  status                 varchar(20)   NOT NULL DEFAULT 'pending',
  -- Added to the work item as a label, so an item created during a lost response can be found.
  tracking_label         varchar(50)   NOT NULL,
  attempts               integer       NOT NULL DEFAULT 1,

  flowpilot_project_id   varchar(64),
  flowpilot_project_key  varchar(32),
  work_item_id           varchar(64),
  work_item_key          varchar(32),
  work_item_url          varchar(600),
  priority               varchar(10),

  attachment_status      varchar(20)   NOT NULL DEFAULT 'not_requested',
  attachment_note        varchar(300)  NOT NULL DEFAULT '',
  last_error_code        varchar(60),
  last_error_message     varchar(500),

  submitted_at           timestamptz,
  created_at             timestamptz   NOT NULL DEFAULT now(),
  updated_at             timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT flowpilot_submissions_report_unique UNIQUE (report_id),
  CONSTRAINT flowpilot_submissions_status_check  CHECK (status IN ('pending', 'created', 'failed', 'unknown')),
  CONSTRAINT flowpilot_submissions_attachment_check
    CHECK (attachment_status IN ('not_requested', 'attached', 'failed', 'skipped')),
  CONSTRAINT flowpilot_submissions_priority_check
    CHECK (priority IS NULL OR priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  CONSTRAINT flowpilot_submissions_attempts_positive CHECK (attempts > 0),
  CONSTRAINT flowpilot_submissions_url_http CHECK (work_item_url IS NULL OR work_item_url ~ '^https?://'),
  -- A created submission always knows its work item and when it was submitted.
  CONSTRAINT flowpilot_submissions_created_has_item
    CHECK (status <> 'created' OR (work_item_id IS NOT NULL AND work_item_key IS NOT NULL
                                   AND work_item_url IS NOT NULL AND submitted_at IS NOT NULL))
);

CREATE INDEX flowpilot_submissions_capture_idx ON flowpilot_submissions (capture_id);

CREATE TRIGGER flowpilot_submissions_set_updated_at
  BEFORE UPDATE ON flowpilot_submissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
