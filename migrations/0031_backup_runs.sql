-- Record how each nightly backup ended, so the shelf can say when the last complete one ran.
-- Not part of the backup itself: restoring an older database keeps this record as it is.
CREATE TABLE backup_runs (
  id            TEXT PRIMARY KEY,     -- the backup's directory in lantern-backups, e.g. 2026-12-04T03-17-00-000Z
  started_at    TEXT NOT NULL,
  finished_at   TEXT NOT NULL,
  complete      INTEGER NOT NULL,     -- 1 once the manifest is written
  reason        TEXT,                 -- why an incomplete run stopped: 'changed' or 'failed'
  object_count  INTEGER,
  chapter_count INTEGER
);
CREATE INDEX backup_runs_started ON backup_runs (started_at);
