-- A turn's changes go live at once; the snapshot taken just before is what Undo restores.
ALTER TABLE chat_messages ADD COLUMN snapshot_id TEXT;
