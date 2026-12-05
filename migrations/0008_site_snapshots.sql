-- Whole-site snapshots: one JSON file per snapshot in the wh-site-snapshots bucket
-- (<siteId>/<time>.json) with every page, the look, the code, the menus and the settings as
-- they were live. Taken before anything goes live; restoring one puts that file back.
CREATE TABLE site_snapshots (
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL REFERENCES sites(id),
  object_key  TEXT NOT NULL,
  reason      TEXT NOT NULL,
  hash        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  author      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX site_snapshots_site ON site_snapshots(site_id, created_at);
