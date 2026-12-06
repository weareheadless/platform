-- The owner's own domain on their site (Cloudflare for SaaS custom hostname).
-- domain_status: pending | active | failed; NULL when none is connected.
ALTER TABLE sites ADD COLUMN domain TEXT;
ALTER TABLE sites ADD COLUMN domain_id TEXT;
ALTER TABLE sites ADD COLUMN domain_status TEXT;
