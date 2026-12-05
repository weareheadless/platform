-- What went live on a hosted site, and how to take it back. The site keeps the revisions;
-- this is the record of who published what, and which revision was live before, so Undo
-- puts exactly that back (or takes a page that was never live offline again).
CREATE TABLE site_publishes (
  id           TEXT PRIMARY KEY,
  site_id      TEXT NOT NULL REFERENCES sites(id),
  collection   TEXT NOT NULL,
  entry_id     TEXT NOT NULL,
  title        TEXT NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('publish','undo','discard')),
  live_before  TEXT,
  live_after   TEXT,
  -- For an undo: the publish it reversed.
  reverses     TEXT REFERENCES site_publishes(id),
  author       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX site_publishes_site ON site_publishes(site_id, created_at);
CREATE INDEX site_publishes_entry ON site_publishes(site_id, entry_id, created_at);
