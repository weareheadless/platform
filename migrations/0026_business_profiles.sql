-- The owner's business, as the owner said it.
--
-- One row per business, written by the intake conversation before the site exists and attached
-- to the site when it is made. It is the app's own record: every tool (the webmaster, the SEO
-- lane, social) gets a projection of it rather than asking the owner again, and the owner can
-- edit it later. `brief` is what the first build reads; the structured columns are what the
-- integrations are given.
--
-- A draft has no site_id yet: the intake runs before the site is created, so the row is keyed by
-- its own id and carries the account. Limits match CrawlSEO's SiteProfile validation, so a sync
-- can never fail on shape.
CREATE TABLE business_profiles (
  id             TEXT PRIMARY KEY,
  customer_id    TEXT NOT NULL REFERENCES customers(id),
  -- Set when a site is made from this profile. Null while the intake is still a draft.
  site_id        TEXT,
  -- draft: the intake is still asking. ready: the owner confirmed it, so the site can be built.
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready')),
  name           TEXT,
  language       TEXT,
  audience       TEXT,
  market         TEXT,
  brand_voice    TEXT,
  services_json  TEXT,
  topics_json    TEXT,
  goals_json     TEXT,
  competitors_json TEXT,
  -- Short statements the owner actually made (hours, no delivery, "we come to you"): the facts
  -- a writer may use. Never a claim the owner did not make.
  facts_json     TEXT,
  -- The words the first build reads: the owner's own description plus those facts.
  brief          TEXT,
  -- Photos the owner sent, kept in R2 until the site exists and they are put in its media.
  photos_json    TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX business_profiles_customer ON business_profiles(customer_id, created_at);
CREATE INDEX business_profiles_site ON business_profiles(site_id);

-- The intake conversation, so a reload continues where it was and nothing the owner said is lost.
CREATE TABLE intake_messages (
  id          TEXT PRIMARY KEY,
  profile_id  TEXT NOT NULL REFERENCES business_profiles(id),
  role        TEXT NOT NULL CHECK (role IN ('owner', 'assistant')),
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX intake_messages_profile ON intake_messages(profile_id, created_at);
