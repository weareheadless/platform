-- Step 5: how a release was built is part of its row, not inferred from other tables.
--
-- `container` — built and published inside the tenant's workspace container under a publish grant.
-- `legacy` — built by the site repository's own workflow (the Wix fallback until its cut-over).
--
-- Existing rows keep their current behaviour: a row that a publish grant named was a container
-- publish; every other row was a repository-workflow release.
ALTER TABLE site_releases ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy' CHECK (source IN ('container','legacy'));

UPDATE site_releases
   SET source = 'container'
 WHERE id IN (SELECT release_id FROM publish_grants WHERE release_id IS NOT NULL);
