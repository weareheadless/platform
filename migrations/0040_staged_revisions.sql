-- A prepared revision, staged as a commit, released only on a press, and rolled back to.
--
-- Slice C made the preview the site's own source served by its own runtime, and named what it
-- built (rev-<content>). That revision lived only on the preview host: to release it, the change
-- had to be committed somewhere the release workflow could build it. These columns are that
-- commit, recorded on the change so the page can say which build a press would publish and refuse
-- one that has moved.
--
-- Staged state is per revision, not per row: the row keeps being the change, and a newer edit in
-- the same working copy is a newer revision. `staged_revision` naming the row's own revision is
-- what makes "Publish this revision" exact; anything else is stale and says so.
ALTER TABLE code_proposals ADD COLUMN staged_branch TEXT;
ALTER TABLE code_proposals ADD COLUMN staged_revision TEXT;
ALTER TABLE code_proposals ADD COLUMN staged_sha TEXT;
-- The git tree the commit carries. A squash merge is a different commit with the same tree, and
-- that tree is what the build must deploy: comparing it is how a release proves it built what the
-- owner was shown, instead of trusting that some workflow succeeded.
ALTER TABLE code_proposals ADD COLUMN staged_tree TEXT;
ALTER TABLE code_proposals ADD COLUMN staged_at TEXT;

-- A release is a release or a rollback, and a rollback names the release it restores. It is its
-- own row: the ledger says the site was moved back, by whom, and to what.
ALTER TABLE site_releases ADD COLUMN kind TEXT NOT NULL DEFAULT 'release';
ALTER TABLE site_releases ADD COLUMN restores TEXT;
