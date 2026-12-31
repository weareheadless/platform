-- Both manual and automatic recommendation runs can hold while waiting for an owner fact.
CREATE TABLE idea_runs_new (
  id             TEXT PRIMARY KEY,
  customer_id    TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  title          TEXT NOT NULL,
  verdict        TEXT NOT NULL CHECK (verdict IN ('accepted','adapted','refused','failed','held')),
  reason         TEXT,
  instruction    TEXT,
  message_id     TEXT,
  model          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  question       TEXT,
  status         TEXT,
  verification   TEXT,
  corrections    INTEGER NOT NULL DEFAULT 0
);

-- The dashboard breaks timestamp ties by rowid. Steps keep pointing to the same run IDs.
INSERT INTO idea_runs_new (
  rowid, id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction,
  message_id, model, created_at, question, status, verification, corrections
)
SELECT rowid, id, customer_id, site_id, opportunity_id, title, verdict, reason, instruction,
       message_id, model, created_at, question, status, verification, corrections
FROM idea_runs;

DROP TABLE idea_runs;
ALTER TABLE idea_runs_new RENAME TO idea_runs;
CREATE INDEX idea_runs_site ON idea_runs(site_id, created_at DESC);
CREATE INDEX idea_runs_idea ON idea_runs(customer_id, opportunity_id, created_at DESC);
