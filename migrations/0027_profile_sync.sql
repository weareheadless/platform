-- How the last push of this profile to the other tools went.
--
-- The owner should be able to see that their details reached the SEO lane (or why not), without
-- the app pretending a sync that failed. `not-connected` is the normal state of an account with
-- no SEO site bound, not a failure.
ALTER TABLE business_profiles ADD COLUMN sync_state TEXT;
ALTER TABLE business_profiles ADD COLUMN sync_detail TEXT;
ALTER TABLE business_profiles ADD COLUMN synced_at TEXT;
