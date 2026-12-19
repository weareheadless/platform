-- The public portfolio declaration carried over from the legacy site-agent configuration
-- (portfolio.sites) on 2026-12-16. Data, not code: apply once after migrations/0052.
-- `customer_id` ties each public card to the platform's customer identity; display fields keep
-- the public wording the marketing site already showed.
INSERT OR REPLACE INTO portfolio_sites
  (key, customer_id, name, domain, url, package, launched_at, visible, sort_order)
VALUES
  ('susi',              'susimacdonald',     'Susi MacDonald',        'susimacdonald.com',        'https://www.susimacdonald.com',        'growth_content', '2026-07-23', 1, 0),
  ('atelier',           'atelier-harmonie',  'Atelier de l''harmonie','atelier-harmonie.com',     'https://www.atelier-harmonie.com',     'growth',         '2026-09-28', 1, 1),
  ('inmersion',         'inmersion',         'Inmersion Freediving',  'inmersionfreediving.com',  'https://inmersionfreediving.com',      'growth',         '2026-11-13', 1, 2),
  ('weareheadless',     'weareheadless',     'We Are Headless',       'weareheadless.com',        'https://weareheadless.com',            'new_site',       '2026-11-28', 1, 3),
  ('casamigo',          'casamigo',          'Casamigo',              'casamigo.net',             'https://www.casamigo.net',             'website',        '2026-07-23', 1, 4),
  ('oceanicvibes',      'oceanicvibes',      'OceanicVibes',          'oceanicvibes.com',         'https://oceanicvibes.com',             'website',        '2026-10-02', 1, 5),
  ('alaguillotine',     'alaguillotine',     'La Guillotine',         'alaguillotine.com',        'https://alaguillotine.com',            'website',        '2026-11-10', 1, 6),
  ('astridrincon',      'astridrincon',      'Astrid Rincon',         'astridrincon.com',         'https://astridrincon.com',             'website',        '2026-11-13', 1, 7),
  ('superincompetence', 'superincompetence', 'Superincompetence',     'superincompetence.com',    'https://superincompetence.com',        'website',        '2026-11-17', 1, 8);
