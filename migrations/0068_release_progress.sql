-- Real step progress for one container publish, reported while it runs and read on reload.
--
-- The last transition the release process actually reported (verify, build, upload, swap,
-- verify-live) and its status. The release row's own state remains the terminal authority; these
-- columns let a reload redraw the same bar, current step and elapsed time without a client guess.
ALTER TABLE site_releases ADD COLUMN progress_step TEXT;
ALTER TABLE site_releases ADD COLUMN progress_status TEXT;
ALTER TABLE site_releases ADD COLUMN progress_detail TEXT;
ALTER TABLE site_releases ADD COLUMN progress_at TEXT;
