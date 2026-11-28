-- Migration 003: QA review, approval and export of reports (Milestone 7).
--
--   content        stays the ORIGINAL AI draft, forever (traceability). A trigger
--                  below refuses any change to it, or to how it was made.
--   review         the QA engineer's edited report (NULL until first saved).
--   severity       the current severity: the AI's suggestion, then the reviewer's choice.
--   priority       chosen by the reviewer (the AI never sets it).
--   revision       +1 on every save/approve/reopen; clients send the revision they
--                  edited so a second browser tab can't silently overwrite changes.
--
-- Status lifecycle:  draft (AI only) → reviewed (saved by QA) → approved (explicitly
-- approved, read-only). Reopening an approved report sets it back to reviewed.

ALTER TABLE reports DROP CONSTRAINT reports_status_check;

ALTER TABLE reports
  ADD COLUMN review       jsonb,
  ADD COLUMN priority     varchar(10),
  ADD COLUMN reviewed_at  timestamptz,
  ADD COLUMN revision     integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT reports_status_check   CHECK (status IN ('draft', 'reviewed', 'approved')),
  ADD CONSTRAINT reports_review_object  CHECK (review IS NULL OR jsonb_typeof(review) = 'object'),
  ADD CONSTRAINT reports_priority_check CHECK (priority IS NULL OR priority IN ('lowest', 'low', 'medium', 'high', 'highest')),
  ADD CONSTRAINT reports_revision_not_negative CHECK (revision >= 0),
  -- Reviewed and approved reports always have the reviewer's version.
  ADD CONSTRAINT reports_reviewed_has_review CHECK (status = 'draft' OR (review IS NOT NULL AND reviewed_at IS NOT NULL)),
  -- An approved report always has a priority.
  ADD CONSTRAINT reports_approved_has_priority CHECK (status <> 'approved' OR priority IS NOT NULL);

-- The AI draft and its audit data can never be changed after it is saved.
CREATE FUNCTION protect_report_ai_draft() RETURNS trigger AS $$
BEGIN
  IF NEW.content IS DISTINCT FROM OLD.content
     OR NEW.analysis_meta IS DISTINCT FROM OLD.analysis_meta
     OR NEW.ai_model IS DISTINCT FROM OLD.ai_model
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.capture_id IS DISTINCT FROM OLD.capture_id THEN
    RAISE EXCEPTION 'The original AI draft of a report cannot be changed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'reports_ai_draft_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER reports_protect_ai_draft
  BEFORE UPDATE ON reports
  FOR EACH ROW EXECUTE FUNCTION protect_report_ai_draft();
