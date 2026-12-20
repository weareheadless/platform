CREATE TABLE media_analysis (
  site_id        TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  media_id       TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('pending','done','failed')),
  attempts       INTEGER NOT NULL DEFAULT 0,
  model          TEXT,
  suggested_name TEXT,
  alt_json       TEXT,
  description    TEXT,
  analysed_at    TEXT,
  error          TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (site_id, media_id)
);
CREATE INDEX media_analysis_status ON media_analysis(site_id, status, attempts);
