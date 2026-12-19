-- Content jobs: the requested work, and one row per occurrence that tried to do it.
--
-- The run ledger (`runs`) is an observation surface: it records what a lane did, and the
-- collector fills it from outside. A job is different — it is the owner's request (make this
-- article now, or every Monday), so it needs a definition that outlives the attempt and a
-- correlation row that says which definition revision an execution used.
--
-- One row per occurrence is claimed before any external call. The unique key below is the
-- invariant the whole layer rests on: the same occurrence of the same definition revision can
-- only ever be claimed once, so a repeated queue message or a duplicate tick cannot become a
-- second paid generation. Retries resume this row; they never insert another.
CREATE TABLE content_jobs (
  id              TEXT PRIMARY KEY,
  customer_id     TEXT NOT NULL REFERENCES customers(id),
  content_kind    TEXT NOT NULL CHECK (content_kind IN ('article', 'collection_entry', 'social', 'newsletter')),
  instruction     TEXT NOT NULL,
  subject         TEXT,
  locales_json    TEXT NOT NULL DEFAULT '[]',
  -- The external reference the destination adapter resolves. It is an issued mapping, not a URL.
  destination_ref TEXT NOT NULL,
  -- An optional existing entry to update: {"collection": "…", "entryId": "…", "baseRevision": "…"}.
  target_json     TEXT,
  schedule_kind   TEXT NOT NULL DEFAULT 'manual' CHECK (schedule_kind IN ('manual', 'once', 'recurring')),
  cron            TEXT,
  once_at         TEXT,
  timezone        TEXT NOT NULL DEFAULT 'UTC',
  next_due_at     TEXT,
  -- Whether the owner authorised a draft or an actual publication. A schedule is never consent.
  delivery        TEXT NOT NULL DEFAULT 'draft' CHECK (delivery IN ('draft', 'publish')),
  state           TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'archived')),
  revision        INTEGER NOT NULL DEFAULT 1,
  missed_slots    INTEGER NOT NULL DEFAULT 0,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- The sweep scans only active jobs with a due instant; this is the index it reads.
CREATE INDEX content_jobs_due ON content_jobs(state, next_due_at);
CREATE INDEX content_jobs_customer ON content_jobs(customer_id, created_at DESC);

CREATE TABLE content_job_runs (
  id                    TEXT PRIMARY KEY,
  job_id                TEXT NOT NULL REFERENCES content_jobs(id),
  definition_revision   INTEGER NOT NULL,
  -- The frozen definition this execution is allowed to use, so a later schedule edit cannot
  -- rewrite what an already-started execution does.
  definition_json       TEXT NOT NULL,
  -- 'manual:<request id>' or 'slot:<the due instant>'. A due instant is one local scheduled slot.
  occurrence_key        TEXT NOT NULL,
  trigger               TEXT NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  stage                 TEXT NOT NULL,
  outcome               TEXT NOT NULL CHECK (outcome IN ('running', 'succeeded', 'held', 'failed', 'missed', 'delivery_unknown')),
  reason_code           TEXT,
  reason_detail         TEXT,
  lease_owner           TEXT,
  lease_expires_at      TEXT,
  attempt               INTEGER NOT NULL DEFAULT 1,
  -- The owner context revision the execution read, so a draft can say what it was written from.
  context_revision      INTEGER,
  -- The stable key handed to Editorial. Persisted before submission; a retry reuses it.
  generation_key        TEXT NOT NULL,
  provider_manifest_id  TEXT,
  provider_manifest_hash TEXT,
  editorial_post_id     TEXT,
  artifact_hash         TEXT,
  assessment            TEXT CHECK (assessment IN ('verified', 'unassessed', 'held')),
  locale_outputs_json   TEXT,
  approval_hash         TEXT,
  approval_actor        TEXT,
  delivery_operation_key TEXT,
  external_entry_id     TEXT,
  external_revision     TEXT,
  delivery_receipt      TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  finished_at           TEXT,
  -- Claim once: one occurrence of one definition revision has exactly one execution.
  UNIQUE (job_id, definition_revision, occurrence_key)
);

CREATE INDEX content_job_runs_job ON content_job_runs(job_id, created_at DESC);
CREATE INDEX content_job_runs_running ON content_job_runs(outcome, lease_expires_at);
