-- The stored review a release was claimed from.
--
-- A release's terminal outcome settles exactly the review that was claimed for it, and never a
-- newer review that happens to share the proposal id. Rollbacks carry no review id.
ALTER TABLE site_releases ADD COLUMN review_id TEXT;
