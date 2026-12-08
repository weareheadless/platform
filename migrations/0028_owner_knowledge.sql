-- The owner's record as a revision, and where it was published.
--
-- Until now the profile was a row of current values: the app pushed a projection and kept no
-- identity for what it pushed, so nothing could say "this is the revision the article was written
-- from". `revision` is that identity, and it moves only when the declarations change — a save that
-- rewrites the same words is not a new revision.
--
-- `published_json` keeps what was last sent, for two reasons: a save that changes nothing must not
-- open a new revision in the knowledge document, and a field the owner cleared has to be named as
-- withdrawn, because the knowledge write merges submitted fields and cannot remove one. The
-- platform is the source for what was withdrawn; the projection on the other side cannot say it.
--
-- `knowledge_*` mirrors how far the publication got, beside `sync_*`, so Settings can say it.
ALTER TABLE business_profiles ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE business_profiles ADD COLUMN published_json TEXT;
ALTER TABLE business_profiles ADD COLUMN knowledge_document_id TEXT;
ALTER TABLE business_profiles ADD COLUMN knowledge_revision INTEGER;
ALTER TABLE business_profiles ADD COLUMN knowledge_state TEXT;
ALTER TABLE business_profiles ADD COLUMN knowledge_detail TEXT;
ALTER TABLE business_profiles ADD COLUMN knowledge_published_at TEXT;

-- A service credential the other app issued for one tenant.
--
-- CrawlSEO issues a `cseo_` token per project, with the scopes it was asked for. It stores only a
-- hash, so the plaintext exists exactly once, at issuance, and has to be kept somewhere to be used:
-- this row is that place, keyed by the project it belongs to, so one tenant's token is its own row
-- and not a shared variable. `workspace_id` comes with it because the knowledge write names the
-- workspace and the project together, and the platform has no other way to learn the workspace.
CREATE TABLE project_credentials (
  project_id   TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  token        TEXT NOT NULL,
  scopes_json  TEXT NOT NULL,
  issued_at    TEXT NOT NULL,
  note         TEXT
);
