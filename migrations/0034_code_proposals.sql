-- A change the assistant proposed to a site's source, and the sketch of what it would look like.
--
-- Reading the code and opening a pull request still left the owner with no way to see the
-- change: a build takes minutes, so the preview cannot be a build. The proposal carries the
-- rendered delta the model stated alongside the source edit (which strings to swap in the live
-- page, and any extra CSS), and the app applies it to the page the site already serves. That is
-- instant and it is honest, because it says what it is: a sketch of the change.
--
-- The row is the approval record: what was proposed, what it would look like, and whether a
-- person has released it. Nothing here can put a change live.
CREATE TABLE IF NOT EXISTS code_proposals (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  message TEXT NOT NULL,
  branch TEXT NOT NULL,
  url TEXT NOT NULL,
  pull_request INTEGER NOT NULL DEFAULT 0,
  files_json TEXT NOT NULL,
  preview_json TEXT,
  status TEXT NOT NULL DEFAULT 'proposed',
  author TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS code_proposals_site ON code_proposals (site_id, created_at);
