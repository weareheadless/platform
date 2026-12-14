-- One durable publish operation per approval press, run by the existing SITE_JOBS queue.
--
-- Publishing is not atomic: a CMS write, a pull-request merge and a workflow dispatch are three
-- different external systems. This row is the one place that says which review/change/proposal
-- was claimed, what steps ran, what each external result was, and whether the operation finished,
-- partly finished, or failed. A retried job reads these stored outcomes instead of repeating an
-- external write that already happened.
--
-- At most one operation may be queued or running for a site at a time; the partial unique index
-- is the database-level serialization, and the action reports a friendly refusal when it fires.
CREATE TABLE IF NOT EXISTS publish_operations (
  id           TEXT PRIMARY KEY,
  site_id      TEXT NOT NULL,
  customer_id  TEXT NOT NULL,
  review_id    TEXT,                         -- site_reviews.id, NULL for a legacy change with no stored review
  change_id    TEXT,                         -- pending_changes.id for the content half
  proposal_id  TEXT,                         -- code_proposals.id for the code half
  release_id   TEXT,                         -- site_releases.id once the code half has started a release
  status       TEXT NOT NULL DEFAULT 'queued', -- queued | running | succeeded | partial | failed
  steps_json   TEXT NOT NULL DEFAULT '[]',   -- [{ name, status, attempt, detail, outcome, retryable, updatedAt }]
  error        TEXT,
  requested_by TEXT,
  created_at   TEXT NOT NULL,
  started_at   TEXT,
  finished_at  TEXT,
  snapshot_id  TEXT,                          -- pre-approval site snapshot for Undo (hosted sites)
  undo_writes_json TEXT,                      -- ledger ids for Undo across partial/retried applies
  run_token    TEXT,                          -- one runner at a time; a duplicate queue message is a no-op
  lease_expires_at TEXT
);

CREATE INDEX IF NOT EXISTS publish_operations_site_created ON publish_operations (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS publish_operations_review ON publish_operations (review_id);
CREATE INDEX IF NOT EXISTS publish_operations_release ON publish_operations (release_id);

-- One active publish per site: a second press while one is queued or running is refused by SQLite
-- itself, not only by a read-then-insert check that two concurrent requests could both pass.
CREATE UNIQUE INDEX IF NOT EXISTS publish_operations_one_active_site
  ON publish_operations (site_id) WHERE status IN ('queued', 'running');
