-- The feed's own memory: what the owner told us about research, and the one weekly
-- paragraph we wrote for them.
--
-- A rating is the owner's judgement about a research finding ("Relevant" / "Not for us"),
-- with an optional reason. It is kept here, keyed by (site, finding), because the product
-- must show what the owner decided even when CrawlSEO is unreachable: the forward to the
-- engine is a retry, never the record. Re-rating a finding updates the row, so the newest
-- judgement is the one the engine is told and the one the panel reads.
CREATE TABLE research_ratings (
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL,
  finding_id  TEXT NOT NULL,
  rating      TEXT NOT NULL CHECK (rating IN ('relevant','ignored')),
  reason      TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (site_id, finding_id)
);
CREATE INDEX research_ratings_site ON research_ratings(site_id, updated_at DESC);

-- The weekly story: generated once per site per week from the feed's own facts and cached
-- here. One row per (site, week). A generation that fails writes nothing, so the plain
-- fallback sentence is shown live and never cached as if it were the story; the next load
-- tries the model again.
CREATE TABLE feed_stories (
  site_id     TEXT NOT NULL,
  week_start  TEXT NOT NULL,
  text        TEXT NOT NULL,
  model       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (site_id, week_start)
);
