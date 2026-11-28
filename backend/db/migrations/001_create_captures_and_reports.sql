-- Migration 001: captures and reports.
--
-- Rules enforced by the database itself (in addition to the API validator),
-- so bad data can't get in even through a bug or a manual script.

-- Keeps updated_at correct on every UPDATE.
CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- captures: one bug capture (evidence) saved from the Chrome extension
-- ---------------------------------------------------------------------------
CREATE TABLE captures (
  id                     uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  status                 varchar(20)   NOT NULL DEFAULT 'draft',

  title                  varchar(150)  NOT NULL,
  description            varchar(5000) NOT NULL,
  expected_result        varchar(2000) NOT NULL DEFAULT '',
  actual_result          varchar(2000) NOT NULL DEFAULT '',

  page_url               varchar(2048) NOT NULL,
  page_title             varchar(500)  NOT NULL DEFAULT '',
  captured_at            timestamptz   NOT NULL,

  -- Flexible evidence documents (shape defined by the API validator).
  environment            jsonb         NOT NULL DEFAULT '{}'::jsonb,
  js_errors              jsonb         NOT NULL
                                       DEFAULT '{"included": false, "status": "not-included", "note": "", "droppedCount": 0, "items": []}'::jsonb,

  -- The image itself stays on disk in uploads/screenshots; only its name is stored here.
  screenshot_file_name   varchar(64)   NOT NULL,
  screenshot_mime_type   varchar(20)   NOT NULL,
  screenshot_size_bytes  integer       NOT NULL,

  created_at             timestamptz   NOT NULL DEFAULT now(),
  updated_at             timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT captures_status_check        CHECK (status IN ('draft', 'analyzed', 'approved')),
  CONSTRAINT captures_title_not_blank     CHECK (btrim(title) <> ''),
  CONSTRAINT captures_description_not_blank CHECK (btrim(description) <> ''),
  CONSTRAINT captures_page_url_http       CHECK (page_url ~ '^https?://'),
  CONSTRAINT captures_environment_object  CHECK (jsonb_typeof(environment) = 'object'),
  CONSTRAINT captures_js_errors_shape     CHECK (jsonb_typeof(js_errors) = 'object'
                                                 AND jsonb_typeof(js_errors -> 'items') = 'array'),
  -- Safe file names only: "<uuid>.png" or "<uuid>.jpg" (no folders, no "..").
  CONSTRAINT captures_screenshot_file_name_safe
    CHECK (screenshot_file_name ~ '^[0-9a-f-]{36}\.(png|jpg)$'),
  CONSTRAINT captures_screenshot_mime_type_check
    CHECK (screenshot_mime_type IN ('image/png', 'image/jpeg')),
  CONSTRAINT captures_screenshot_size_positive CHECK (screenshot_size_bytes > 0),
  -- Two captures can never point at the same image file.
  CONSTRAINT captures_screenshot_file_name_unique UNIQUE (screenshot_file_name)
);

-- The dashboard lists captures newest first and filters by status.
CREATE INDEX captures_created_at_idx ON captures (created_at DESC);
CREATE INDEX captures_status_created_at_idx ON captures (status, created_at DESC);

CREATE TRIGGER captures_set_updated_at
  BEFORE UPDATE ON captures
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- reports: structured bug reports for a capture (filled by the AI milestone).
-- A capture can have several versions of its report; deleting the capture
-- deletes its reports.
-- ---------------------------------------------------------------------------
CREATE TABLE reports (
  id           uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id   uuid         NOT NULL REFERENCES captures (id) ON DELETE CASCADE,
  version      integer      NOT NULL DEFAULT 1,
  status       varchar(20)  NOT NULL DEFAULT 'draft',
  source       varchar(20)  NOT NULL DEFAULT 'ai',
  ai_model     varchar(100),
  severity     varchar(20),
  -- The report itself (summary, steps to reproduce, expected/actual, …).
  content      jsonb        NOT NULL DEFAULT '{}'::jsonb,
  approved_at  timestamptz,
  created_at   timestamptz  NOT NULL DEFAULT now(),
  updated_at   timestamptz  NOT NULL DEFAULT now(),

  CONSTRAINT reports_version_positive CHECK (version > 0),
  CONSTRAINT reports_status_check     CHECK (status IN ('draft', 'approved')),
  CONSTRAINT reports_source_check     CHECK (source IN ('ai', 'manual')),
  CONSTRAINT reports_severity_check   CHECK (severity IS NULL OR severity IN ('low', 'medium', 'high', 'critical')),
  CONSTRAINT reports_content_object   CHECK (jsonb_typeof(content) = 'object'),
  -- An approved report must say when it was approved.
  CONSTRAINT reports_approved_at_check CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CONSTRAINT reports_capture_version_unique UNIQUE (capture_id, version)
);

-- (capture_id, version) above is also the index for "reports of this capture".
CREATE INDEX reports_status_idx ON reports (status);

CREATE TRIGGER reports_set_updated_at
  BEFORE UPDATE ON reports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
