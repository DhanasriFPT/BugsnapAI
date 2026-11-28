-- Migration 004: Jira Cloud integration (Milestone 9).
--
--   jira_connections   the ONE Jira Cloud connection of this BugSnap AI installation
--                      (BugSnap AI has no user accounts). Tokens are stored ENCRYPTED
--                      (AES-256-GCM, "v1:" format) and never in plain text.
--   jira_oauth_states  pending "Connect Jira" attempts: only a SHA-256 hash of the OAuth
--                      state is stored; each state expires after 10 minutes and is used once.
--   jira_submissions   the link between a report version and the Jira issue created from it.
--                      One row per report (UNIQUE), so a report can't create two issues.
--
-- Submission status:  pending (Jira request running) → created
--                                                     → failed  (Jira said no; retry allowed)
--                                                     → unknown (no clear answer; a retry first
--                                                                searches Jira for the issue)

CREATE TABLE jira_connections (
  id                        smallint      PRIMARY KEY DEFAULT 1,
  status                    varchar(20)   NOT NULL DEFAULT 'active',
  cloud_id                  varchar(64)   NOT NULL,
  site_url                  varchar(255)  NOT NULL,
  site_name                 varchar(255)  NOT NULL DEFAULT '',
  account_id                varchar(128)  NOT NULL,
  account_name              varchar(255)  NOT NULL DEFAULT '',
  scopes                    varchar(1000) NOT NULL DEFAULT '',
  access_token_encrypted    text,
  refresh_token_encrypted   text,
  access_token_expires_at   timestamptz,
  connected_at              timestamptz   NOT NULL DEFAULT now(),
  refreshed_at              timestamptz,
  last_error                varchar(60),
  created_at                timestamptz   NOT NULL DEFAULT now(),
  updated_at                timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT jira_connections_single_row   CHECK (id = 1),
  CONSTRAINT jira_connections_status_check CHECK (status IN ('active', 'reauth_required')),
  CONSTRAINT jira_connections_site_https   CHECK (site_url ~ '^https://'),
  CONSTRAINT jira_connections_access_token_encrypted  CHECK (access_token_encrypted IS NULL OR access_token_encrypted ~ '^v1:'),
  CONSTRAINT jira_connections_refresh_token_encrypted CHECK (refresh_token_encrypted IS NULL OR refresh_token_encrypted ~ '^v1:'),
  CONSTRAINT jira_connections_active_has_token
    CHECK (status <> 'active' OR (access_token_encrypted IS NOT NULL AND access_token_expires_at IS NOT NULL))
);

CREATE TRIGGER jira_connections_set_updated_at
  BEFORE UPDATE ON jira_connections
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE jira_oauth_states (
  state_hash  char(64)      PRIMARY KEY,
  return_to   varchar(300)  NOT NULL DEFAULT '/settings',
  created_at  timestamptz   NOT NULL DEFAULT now(),
  expires_at  timestamptz   NOT NULL,

  CONSTRAINT jira_oauth_states_hash_hex   CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  -- Only paths inside the dashboard (no "//evil.example" open redirects).
  CONSTRAINT jira_oauth_states_return_to_path CHECK (return_to ~ '^/[^/\\]')
);

CREATE TABLE jira_submissions (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id          uuid          NOT NULL REFERENCES captures (id) ON DELETE CASCADE,
  report_id           uuid          NOT NULL REFERENCES reports (id) ON DELETE CASCADE,
  report_version      integer       NOT NULL,
  status              varchar(20)   NOT NULL DEFAULT 'pending',
  -- Added to the Jira issue as a label, so an issue created during a lost response can be found.
  tracking_label      varchar(64)   NOT NULL,
  attempts            integer       NOT NULL DEFAULT 1,

  jira_cloud_id       varchar(64),
  jira_project_key    varchar(255),
  jira_issue_type_id  varchar(32),
  jira_issue_id       varchar(32),
  jira_issue_key      varchar(64),
  jira_issue_url      varchar(600),

  attachment_status   varchar(20)   NOT NULL DEFAULT 'not_requested',
  attachment_note     varchar(300)  NOT NULL DEFAULT '',
  last_error_code     varchar(60),
  last_error_message  varchar(500),

  submitted_at        timestamptz,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  updated_at          timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT jira_submissions_report_unique  UNIQUE (report_id),
  CONSTRAINT jira_submissions_status_check   CHECK (status IN ('pending', 'created', 'failed', 'unknown')),
  CONSTRAINT jira_submissions_attachment_check
    CHECK (attachment_status IN ('not_requested', 'attached', 'failed', 'skipped')),
  CONSTRAINT jira_submissions_attempts_positive CHECK (attempts > 0),
  CONSTRAINT jira_submissions_issue_url_https CHECK (jira_issue_url IS NULL OR jira_issue_url ~ '^https://'),
  -- A created submission always knows its Jira issue and when it was submitted.
  CONSTRAINT jira_submissions_created_has_issue
    CHECK (status <> 'created' OR (jira_issue_id IS NOT NULL AND jira_issue_key IS NOT NULL
                                   AND jira_issue_url IS NOT NULL AND submitted_at IS NOT NULL))
);

CREATE INDEX jira_submissions_capture_idx ON jira_submissions (capture_id);

CREATE TRIGGER jira_submissions_set_updated_at
  BEFORE UPDATE ON jira_submissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
