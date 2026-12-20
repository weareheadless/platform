-- The staging quota's base is a counter, not a listing.
--
-- Every staged-upload request used to list `assets/` in the site's bucket to answer "how many
-- bytes are staged?": two paginated R2 calls per uploaded blob, which is what made a large
-- publish cost thousands of API calls and run into the account's rate limit. The counter is
-- added to on each successful staging write, reset to the exact listing by the batch presence
-- call and by the retention pass, and read on the upload path instead of listing.
--
-- `bytes` is the sum of the sizes of the blobs under `assets/`; a site with no row has not
-- staged anything yet (the first read reconciles it from one listing).
CREATE TABLE IF NOT EXISTS site_staged_bytes (
  site_id TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
