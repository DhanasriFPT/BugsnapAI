-- Migration 006: AI QA Agent, phase 1 — features under test.
--
--   qa_features  a newly developed or changed feature that the QA Agent will test.
--                Created by hand (requirements, user stories) or from git changes
--                (a commit, a branch comparison, uncommitted changes or a list of files).
--
-- Feature IDs (FEAT-001, FEAT-002, …) come from the identity column "seq" and never repeat.
-- Detected facts (changed files, impacted modules, related APIs, related tests) are stored
-- separately from what people wrote (description, requirements, acceptance criteria), because
-- changed code alone does not describe the expected business behaviour.
-- Nothing in this migration changes an existing table.

CREATE TABLE qa_features (
  id                    uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                   integer       GENERATED ALWAYS AS IDENTITY,
  feature_key           varchar(20)   GENERATED ALWAYS AS ('FEAT-' || lpad(seq::text, 3, '0')) STORED,

  name                  varchar(150)  NOT NULL,
  description           text          NOT NULL DEFAULT '',
  -- Requirements and user stories, as written by people.
  requirements          text          NOT NULL DEFAULT '',
  -- [{ "id": "AC-1", "text": "…" }]
  acceptance_criteria   jsonb         NOT NULL DEFAULT '[]',
  testing_scope         text          NOT NULL DEFAULT '',

  -- How the feature was found: manual | git_commit | git_branch | git_working_tree | changed_files
  source                varchar(20)   NOT NULL DEFAULT 'manual',
  -- The git input used for detection, e.g. { "commit": "…" } or { "base": "main", "head": "feature/x" }.
  git_ref               jsonb         NOT NULL DEFAULT '{}',

  -- Detected from the repository (facts, not opinions).
  changed_files         jsonb         NOT NULL DEFAULT '[]',  -- [{ path, status, additions, deletions }]
  impacted_modules      jsonb         NOT NULL DEFAULT '[]',  -- [{ name: "Backend · services/captureService", kind: "changed" | "dependent" }]
  related_apis          jsonb         NOT NULL DEFAULT '[]',  -- ["PUT /api/captures/:id", …]
  ui_pages              jsonb         NOT NULL DEFAULT '[]',  -- [{ path: "/bugs", component: "CaptureListPage" }]
  related_tests         jsonb         NOT NULL DEFAULT '[]',  -- existing regression tests: ["tests/api/captures.spec.js", …]

  -- Risk: estimated from the changes, and editable by people.
  risk_level            varchar(10)   NOT NULL DEFAULT 'medium',
  -- What the analyzer estimated (NULL for manual features without changed files), and why.
  risk_estimate         varchar(10),
  risk_reasons          jsonb         NOT NULL DEFAULT '[]',
  -- 'estimate' while risk_level is the analyzer's estimate; 'person' once someone set it.
  risk_set_by           varchar(10)   NOT NULL DEFAULT 'estimate',
  -- Requirements that are missing and need review before tests can be trusted.
  missing_requirements  jsonb         NOT NULL DEFAULT '[]',

  created_at            timestamptz   NOT NULL DEFAULT now(),
  updated_at            timestamptz   NOT NULL DEFAULT now(),

  CONSTRAINT qa_features_seq_unique         UNIQUE (seq),
  CONSTRAINT qa_features_key_unique         UNIQUE (feature_key),
  CONSTRAINT qa_features_name_not_blank     CHECK (btrim(name) <> ''),
  CONSTRAINT qa_features_source_check
    CHECK (source IN ('manual', 'git_commit', 'git_branch', 'git_working_tree', 'changed_files')),
  CONSTRAINT qa_features_risk_check         CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  CONSTRAINT qa_features_risk_estimate_check
    CHECK (risk_estimate IS NULL OR risk_estimate IN ('low', 'medium', 'high', 'critical')),
  CONSTRAINT qa_features_risk_set_by_check  CHECK (risk_set_by IN ('estimate', 'person')),
  CONSTRAINT qa_features_git_ref_object     CHECK (jsonb_typeof(git_ref) = 'object'),
  CONSTRAINT qa_features_ac_array           CHECK (jsonb_typeof(acceptance_criteria) = 'array'),
  CONSTRAINT qa_features_files_array        CHECK (jsonb_typeof(changed_files) = 'array'),
  CONSTRAINT qa_features_modules_array      CHECK (jsonb_typeof(impacted_modules) = 'array'),
  CONSTRAINT qa_features_apis_array         CHECK (jsonb_typeof(related_apis) = 'array'),
  CONSTRAINT qa_features_pages_array        CHECK (jsonb_typeof(ui_pages) = 'array'),
  CONSTRAINT qa_features_tests_array        CHECK (jsonb_typeof(related_tests) = 'array'),
  CONSTRAINT qa_features_reasons_array      CHECK (jsonb_typeof(risk_reasons) = 'array'),
  CONSTRAINT qa_features_missing_array      CHECK (jsonb_typeof(missing_requirements) = 'array')
);

CREATE INDEX qa_features_created_idx ON qa_features (created_at DESC);

CREATE TRIGGER qa_features_set_updated_at
  BEFORE UPDATE ON qa_features
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
