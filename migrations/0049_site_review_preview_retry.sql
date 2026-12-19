-- A failed native Wix preview can be prepared again for the same exact revision. This marks the
-- one in-flight retry so two concurrent presses cannot both freeze a new review; a stale claim is
-- reclaimable after the guard window.
ALTER TABLE site_reviews ADD COLUMN preview_retry_at TEXT;
