-- A change the assistant prepared on a connected site, waiting for the owner.
--
-- The connector used to write straight into the live CMS: the owner asked for a word change and it
-- was live before she could look at it. The approval layer only covered code, so for the changes
-- she actually asks for there was never anything to preview.
--
-- A write is now recorded as the call it would make (tool + arguments), with the strings it would
-- change. Nothing is sent to the provider until she approves it, and then the calls are replayed in
-- order through the same connector — so a create whose id a later update needs still works, and
-- every write lands in `site_writes` as usual, which is what Undo reverses.
CREATE TABLE IF NOT EXISTS pending_changes (
  id          TEXT PRIMARY KEY,
  site_id     TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  message     TEXT NOT NULL,
  calls_json  TEXT NOT NULL,     -- [{ tool, args, swaps, expect }] in the order they were made
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | applied | withdrawn | superseded | stale
  author      TEXT,
  created_at  TEXT NOT NULL,
  applied_at  TEXT
);

CREATE INDEX IF NOT EXISTS pending_changes_customer ON pending_changes (customer_id, created_at DESC);
