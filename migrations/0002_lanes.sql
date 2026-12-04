INSERT INTO lanes (id, name, description, stale_after_h) VALUES
  ('website',    'Website',    'CrawlSEO syncs, crawls, research and the monthly cycle', 48),
  ('social',     'Social',     'Editor brief -> editorial gate -> Cicero render -> Facebook Page', 96),
  ('articles',   'Articles',   'Article brief -> editorial -> Wix Blog', 216),
  ('newsletter', 'Newsletter', 'Weekly issue composed into HubSpot drafts; a person sends it', 216);

-- Which stage represents the lane's own cycle, as opposed to one item passing through it.
--
-- A lane holds many runs: a social post at the gate, a render, a publication. The headline
-- "last run" is the cycle — the clock that should have fired — so a failed cycle cannot be
-- hidden behind a newer post that merely reached the gate. NULL means every run counts.
ALTER TABLE lanes ADD COLUMN cycle_stage TEXT;

UPDATE lanes SET cycle_stage = NULL WHERE id = 'website';   -- every job is the lane working
UPDATE lanes SET cycle_stage = 'cycle' WHERE id = 'social'; -- the social-cycle invocation
UPDATE lanes SET cycle_stage = 'cron' WHERE id = 'articles'; -- the weekly article cron
UPDATE lanes SET cycle_stage = 'draft' WHERE id = 'newsletter'; -- one composition run
