-- A click that put a site's source live, and the run that did it.
--
-- The change itself is a pull request; the release is a workflow in the customer's own
-- repository (the platform runs no build — AGENTS.md), and the platform only dispatches it and
-- reads the answer. This row is that link: which proposal, which commit, which run, and what the
-- run said. It is why the chat can know a change is live instead of saying "proposed" forever,
-- and why the card can say "live at 14:02" rather than "released".
--
-- The credential is the site's own Wix key, sealed per site; nothing here holds a session.
CREATE TABLE IF NOT EXISTS site_releases (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  proposal_id TEXT,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  -- The merged commit the run builds; the run is looked up by it when the dispatch is slow.
  sha TEXT,
  run_id TEXT,
  run_url TEXT,
  -- dispatched = the run has not been seen yet; running/succeeded/failed come from GitHub.
  state TEXT NOT NULL DEFAULT 'dispatched',
  detail TEXT,
  requested_by TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS site_releases_site ON site_releases (site_id, created_at);
CREATE INDEX IF NOT EXISTS site_releases_proposal ON site_releases (proposal_id);
