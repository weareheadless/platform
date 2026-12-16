-- Where the topics/scope of a weekly market-research admission came from.
--
-- 'owner' is the D1 business profile's own words (the owner-confirmed record).
-- 'crawler_assumed' means the owner profile was absent or had no topics/services, so the
-- site's CrawlSEO context (crawler-extracted, unconfirmed) supplied the topics and language.
-- Null on rows written before this column existed.
ALTER TABLE market_research ADD COLUMN scope_source TEXT;
