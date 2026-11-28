-- Migration 002: how each AI report was produced (model, prompt version, what
-- evidence was shared, what was redacted, timing, token usage). Kept separate
-- from `content` (the report itself) so the report can be edited later without
-- losing this audit information.
ALTER TABLE reports
  ADD COLUMN analysis_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT reports_analysis_meta_object CHECK (jsonb_typeof(analysis_meta) = 'object');

-- No new index needed: "latest report of a capture" uses the existing unique
-- (capture_id, version) index, read backwards.
