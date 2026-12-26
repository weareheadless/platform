-- Pin the exact provider request before the first POST. A retry must never
-- regenerate a category, move the observation window or use a newer profile.
ALTER TABLE market_research ADD COLUMN request_json TEXT;
ALTER TABLE market_research ADD COLUMN scope_receipt_json TEXT;
