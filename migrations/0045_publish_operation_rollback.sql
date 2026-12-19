-- A rollback is a publish operation too: it restores a previously verified tree through the same
-- durable journal, job queue and release watcher as any other publish. It has no new review or
-- change to claim, so it names the release it restores instead.
ALTER TABLE publish_operations ADD COLUMN kind TEXT NOT NULL DEFAULT 'publish';
ALTER TABLE publish_operations ADD COLUMN rollback_target_id TEXT; -- site_releases.id for a rollback
