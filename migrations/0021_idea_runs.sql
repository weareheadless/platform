-- One row per time the autopilot was asked to implement a CrawlSEO idea.
--
-- The row is written before the site is touched, so a refusal, a model failure and a turn
-- that ran all leave a record the owner can read. It is keyed by (site, opportunity): the
-- newest row for an idea is what the idea page shows, and re-running the idea appends a new
-- row rather than overwriting the reason it was refused the first time.
--
-- `verdict` is the autopilot's own judgement, not the outcome of the turn:
--   accepted  the proposal was right as written
--   adapted   the intent was right, the instruction was rewritten
--   refused   nothing was sent to the webmaster
--   failed    the check could not be made; nothing was sent
-- `message_id` is the owner's message in the site's conversation, when there is one.
CREATE TABLE idea_runs (
  id             TEXT PRIMARY KEY,
  customer_id    TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  opportunity_id TEXT NOT NULL,
  title          TEXT NOT NULL,
  verdict        TEXT NOT NULL CHECK (verdict IN ('accepted','adapted','refused','failed')),
  reason         TEXT,
  instruction    TEXT,
  message_id     TEXT,
  model          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX idea_runs_site ON idea_runs(site_id, created_at DESC);
CREATE INDEX idea_runs_idea ON idea_runs(customer_id, opportunity_id, created_at DESC);
