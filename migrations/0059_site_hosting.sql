-- Step 5: where a site is hosted is a site property, not a tenant flag.
--
-- `platform` — an EmDash site on wh-sites whose front lives in the site's own repository.
-- `wix` — a Wix-managed headless site.
-- `worker` — the site's own Worker (a data app with no CMS).
--
-- Existing rows keep their current behaviour: EmDash rows are platform sites and connected Wix
-- rows are Wix sites.
ALTER TABLE sites ADD COLUMN hosting TEXT NOT NULL DEFAULT 'platform' CHECK (hosting IN ('platform','wix','worker'));

UPDATE sites SET hosting = 'wix' WHERE provider = 'wix';
