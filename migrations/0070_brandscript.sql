-- The owner's story, per customer segment, as the owner accepted it.
--
-- CrawlSEO drafts a brandscript from the owner's declarations and the site's evidence; the owner
-- edits and accepts it in Settings, and it is published through the business-knowledge channel
-- like any other declared field. `brandscript_json` is null until the owner accepts one.
ALTER TABLE business_profiles ADD COLUMN brandscript_json TEXT;
