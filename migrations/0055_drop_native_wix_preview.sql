-- Native Wix preview is removed: previews are the tenant's running dev server on the working copy,
-- addressed through the sandbox Worker (ARCHITECTURE rule 7; TENANT-FROM-ZERO). These two columns
-- only ever recorded that old path's preview URL and retry claim.
ALTER TABLE site_reviews DROP COLUMN preview_url;
ALTER TABLE site_reviews DROP COLUMN preview_retry_at;
