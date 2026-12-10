-- Migration 012: Instant Replay screen recordings attached to captures.
--
-- One recording per capture at most. The video stays on disk in uploads/recordings (like
-- screenshots); this table holds its metadata. Deleting a capture deletes its recording row
-- (the service removes the file). New table only: no existing data changes.
CREATE TABLE capture_recordings (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id        uuid          NOT NULL UNIQUE REFERENCES captures (id) ON DELETE CASCADE,
  file_name         varchar(64)   NOT NULL UNIQUE,
  mime_type         varchar(40)   NOT NULL,
  size_bytes        integer       NOT NULL,
  duration_ms       integer       NOT NULL,
  width             integer,
  height            integer,
  codec             varchar(20)   NOT NULL DEFAULT '',
  recorded_from     timestamptz,
  recorded_until    timestamptz,
  -- Always 'ready': a recording is stored only after its content was checked.
  processing_status varchar(20)   NOT NULL DEFAULT 'ready',
  -- BugSnap AI has no user accounts; this names the client that uploaded the video.
  created_by        varchar(100)  NOT NULL DEFAULT 'BugSnap AI extension',
  created_at        timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT capture_recordings_mime_check CHECK (mime_type = 'video/webm'),
  CONSTRAINT capture_recordings_size_check CHECK (size_bytes > 0),
  CONSTRAINT capture_recordings_duration_check CHECK (duration_ms > 0 AND duration_ms <= 600000),
  CONSTRAINT capture_recordings_dimensions_check CHECK ((width IS NULL OR width > 0) AND (height IS NULL OR height > 0)),
  CONSTRAINT capture_recordings_status_check CHECK (processing_status IN ('ready')),
  CONSTRAINT capture_recordings_period_check CHECK (recorded_from IS NULL OR recorded_until IS NULL OR recorded_from <= recorded_until)
);

CREATE INDEX capture_recordings_created_at_idx ON capture_recordings (created_at);
