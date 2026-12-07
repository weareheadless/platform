-- Hub events: one row per (site, event, ref, ability) the hub has been asked to run.
--
-- The unique key is the idempotency guard: the engine may notify more than once for the same
-- stored submission (a retry, a double submit), and the hub must deliver the message once.
-- `ref` is the submission's entry id on the site; `ability` is the side effect the rule chose.
CREATE TABLE hub_runs (
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  ref         TEXT NOT NULL,
  ability     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('queued','sent','failed')),
  error       TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (site_id, event_type, ref, ability)
);
CREATE INDEX hub_runs_site ON hub_runs(site_id, created_at DESC);
CREATE INDEX hub_runs_status ON hub_runs(status, updated_at DESC);
