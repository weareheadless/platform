-- Async container publish result: the dashboard records the DO's report on the grant and release.
-- A dry-run publish reports {previewId, previewUrl} instead of a live URL; the release keeps both
-- a live URL and a preview result so the UI can show running/succeeded/failed with the right link.
ALTER TABLE publish_grants ADD COLUMN result_preview_id TEXT;
ALTER TABLE publish_grants ADD COLUMN result_preview_url TEXT;
ALTER TABLE site_releases ADD COLUMN preview_id TEXT;
ALTER TABLE site_releases ADD COLUMN preview_url TEXT;
