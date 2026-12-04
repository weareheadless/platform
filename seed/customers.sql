-- The starting registry. This is data: it was read off each system on 2026-12-05 and is
-- re-checked with the commands in docs/SPEC.md Appendix A before it is applied. Test tenants
-- (demo, ada-e2e-*, coralpark, testbrand, liveverify, repro, designverify) are deliberately
-- absent: their runs arrive unmapped, which is how the interface shows them.
--
-- The crawlseo_project value is CrawlSEO's internal project id, not externalProjectId.

INSERT INTO customers (id, name, domain, status) VALUES
  ('susimacdonald',  'Susi MacDonald',        'www.susimacdonald.com',  'active'),
  ('atelier-harmonie', 'Atelier Harmonie',     'atelier-harmonie.com',   'active'),
  ('oceanicvibes',   'Oceanic Vibes',          'oceanicvibes.com',       'active'),
  ('astridrincon',   'Astrid Rincon',          'astridrincon.com',       'active'),
  ('casamigo',       'Casamigo',               'casamigo.net',           'active'),
  ('inmersion',      'Inmersión Freediving',   'inmersionfreediving.com','active'),
  ('superincompetence', 'Super Incompetence',  'superincompetence.com',  'active'),
  ('weareheadless',  'We Are Headless',        'weareheadless.com',      'active'),
  ('alaguillotine',  'Ala Guillotine',         'alaguillotine.com',      'active');

INSERT INTO bindings (customer_id, system, value, note) VALUES
  -- susimacdonald
  ('susimacdonald', 'crawlseo_project', 'cmvaflxqc0002oyyiidz5h8k1', NULL),
  ('susimacdonald', 'crawlseo_site',    'cmrxqmohr0005oyk6vm88zy65', NULL),
  ('susimacdonald', 'editorial_tenant', 'susimacdonald', NULL),
  ('susimacdonald', 'cicero_brand',     'susimacdonald', NULL),
  ('susimacdonald', 'wix_site',         '56c47f5c-d185-462a-9587-bccb201763a9', NULL),
  ('susimacdonald', 'hubspot_portal',   '21881116', NULL),
  ('susimacdonald', 'platform',         'wix', NULL),
  -- atelier-harmonie
  ('atelier-harmonie', 'crawlseo_project', 'cmulsoose000soyqfuk5fji4m', NULL),
  ('atelier-harmonie', 'crawlseo_site',    'cmulsoosk000uoyqfntc58hx5', NULL),
  ('atelier-harmonie', 'editorial_tenant', 'atelier', NULL),
  ('atelier-harmonie', 'editorial_tenant', 'atelier-harmonie', NULL),
  ('atelier-harmonie', 'editorial_tenant', 'cmulsoosk000uoyqfntc58hx5', 'named by site id'),
  ('atelier-harmonie', 'cicero_brand',     'cmulsoosk000uoyqfntc58hx5', NULL),
  ('atelier-harmonie', 'cicero_brand',     'atelier', NULL),
  ('atelier-harmonie', 'platform',         'wix', NULL),
  -- oceanicvibes
  ('oceanicvibes', 'crawlseo_project', 'cmuriqdgn00m6oyqf7wzdkxp6', NULL),
  ('oceanicvibes', 'crawlseo_site',    'cmuriqdgv00m8oyqfit3vbvbw', NULL),
  ('oceanicvibes', 'editorial_tenant', 'oceanicvibes', NULL),
  ('oceanicvibes', 'editorial_tenant', 'cmuriqdgv00m8oyqfit3vbvbw', 'named by site id'),
  ('oceanicvibes', 'cicero_brand',     'cmuriqdgv00m8oyqfit3vbvbw', NULL),
  ('oceanicvibes', 'cicero_brand',     'oceanicvibes', NULL),
  ('oceanicvibes', 'site_agent_tenant','oceanicvibes', NULL),
  ('oceanicvibes', 'platform',         'payload_helloada', NULL),
  -- astridrincon
  ('astridrincon', 'crawlseo_project', 'cmwf878vp0042oy3rn6vv6yl1', NULL),
  ('astridrincon', 'crawlseo_site',    'cmwf8790t0044oy3rhdkd7zse', NULL),
  ('astridrincon', 'editorial_tenant', 'site-ff8e9af06f56201f', NULL),
  ('astridrincon', 'editorial_tenant', 'astridrincon', NULL),
  ('astridrincon', 'cicero_brand',     'astridrincon', NULL),
  ('astridrincon', 'site_agent_tenant','site-ff8e9af06f56201f', NULL),
  ('astridrincon', 'platform',         'payload_helloada', NULL),
  -- casamigo
  ('casamigo', 'crawlseo_project', 'cmvl995bo0002oy5qugs9j9kb', NULL),
  ('casamigo', 'crawlseo_site',    'cmrxpa3x10003oyhrbhhmn84g', NULL),
  ('casamigo', 'site_agent_tenant','casamigo', NULL),
  ('casamigo', 'platform',         'webflow', NULL),
  -- inmersion
  ('inmersion', 'crawlseo_project', 'cmwfjga4w001coyf815prfo4s', NULL),
  ('inmersion', 'crawlseo_site',    'cmwfjga50001eoyf8adj3fqoc', NULL),
  ('inmersion', 'editorial_tenant', 'inmersion-freediving-bb2a4e404a7fcea4', NULL),
  ('inmersion', 'site_agent_tenant','inmersion-freediving-bb2a4e404a7fcea4', NULL),
  ('inmersion', 'platform',         'payload_helloada', NULL),
  -- superincompetence
  ('superincompetence', 'crawlseo_project', 'cmwkx7td90129oyrnk9944ldw', NULL),
  ('superincompetence', 'crawlseo_site',    'cmwkx7tfc012boyrnt9wev524', NULL),
  ('superincompetence', 'site_agent_tenant','site-be8225c72f3ba01a', NULL),
  ('superincompetence', 'platform',         'payload_helloada', NULL),
  -- weareheadless
  ('weareheadless', 'crawlseo_project', 'cmx0ppf6500mfoyts7urbur28', NULL),
  ('weareheadless', 'crawlseo_site',    'cmx0ppf6d00mhoytsoslsbmd0', NULL),
  ('weareheadless', 'site_agent_tenant','weareheadless', NULL),
  ('weareheadless', 'platform',         'repo', NULL),
  -- alaguillotine
  ('alaguillotine', 'crawlseo_project', 'cmwanrbur003roy8byqwowf7j', NULL),
  ('alaguillotine', 'crawlseo_site',    'cmwanrc5u003toy8b2ywewcvr', NULL),
  ('alaguillotine', 'site_agent_tenant','alaguillotine', NULL),
  ('alaguillotine', 'platform',         'wordpress', NULL);

-- Display-only schedules in phase 1: every lane still runs on the box's own clock, and the
-- interface says so. schedule_controlled becomes 1 when the platform's scheduler owns it.
INSERT INTO lane_configs (customer_id, lane_id, enabled, schedule_text, adapter)
SELECT c.id, 'website', 1, 'Worker cycle every 6 h; monthly cycle', 'crawlseo'
FROM customers c WHERE EXISTS (SELECT 1 FROM bindings b WHERE b.customer_id = c.id AND b.system = 'crawlseo_project');

INSERT INTO lane_configs (customer_id, lane_id, enabled, schedule_text, adapter)
SELECT DISTINCT c.id, 'social', 1, 'Mon/Wed/Fri ~06:10 (social-cycle.timer)', 'facebook_page'
FROM customers c
WHERE EXISTS (SELECT 1 FROM bindings b WHERE b.customer_id = c.id AND b.system = 'cicero_brand')
  AND EXISTS (SELECT 1 FROM bindings b WHERE b.customer_id = c.id AND b.system = 'crawlseo_project');

INSERT INTO lane_configs (customer_id, lane_id, enabled, schedule_text, adapter) VALUES
  ('susimacdonald', 'articles',   1, 'Mon 07:30 (REAIupdate cron)', 'wix_blog'),
  ('susimacdonald', 'newsletter', 1, 'Mon 09:00 (MCP cron)',        'hubspot');
