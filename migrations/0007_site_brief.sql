-- What the customer said about their business when they asked for the site. The first
-- webmaster turn builds the pages from it; brief_used_at makes that happen exactly once.
ALTER TABLE sites ADD COLUMN brief TEXT;
ALTER TABLE sites ADD COLUMN brief_used_at TEXT;
