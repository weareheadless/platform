-- The undo point for a connected site's turn.
--
-- An EmDash site is snapshotted as a whole, so a message carries `snapshot_id`. A Wix site has no
-- whole-site snapshot: its connector records every write in `site_writes` with the value it
-- replaced. The turn's write ids are kept here (a JSON array), which is what "Undo" reverses and
-- what a history of saves will read.
ALTER TABLE chat_messages ADD COLUMN undo_writes TEXT;
