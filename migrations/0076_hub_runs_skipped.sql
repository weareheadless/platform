-- A visitor confirmation may be intentionally omitted without treating the owner delivery as failed.
CREATE TABLE hub_runs_new (
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  ref         TEXT NOT NULL,
  ability     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('queued','sent','failed','skipped')),
  error       TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (site_id, event_type, ref, ability)
);
INSERT INTO hub_runs_new (id, site_id, event_type, ref, ability, status, error, attempts, created_at, updated_at)
SELECT id, site_id, event_type, ref, ability, status, error, attempts, created_at, updated_at FROM hub_runs;
DROP TABLE hub_runs;
ALTER TABLE hub_runs_new RENAME TO hub_runs;
CREATE INDEX hub_runs_site ON hub_runs(site_id, created_at DESC);
CREATE INDEX hub_runs_status ON hub_runs(status, updated_at DESC);
