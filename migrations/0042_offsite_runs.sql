-- Record each push of a nightly backup to the off-site bucket, so the shelf can say when it last caught up.
-- Not part of the backup itself: restoring an older database keeps this record as it is.
CREATE TABLE offsite_runs (
  id             TEXT PRIMARY KEY,     -- when the push started, as an ISO timestamp
  backup_id      TEXT,                 -- the local backup it pushed; NULL when it never got that far
  started_at     TEXT NOT NULL,
  finished_at    TEXT NOT NULL,
  state          TEXT NOT NULL,        -- 'done', 'partial' or 'failed'
  uploaded       INTEGER NOT NULL DEFAULT 0,
  uploaded_bytes INTEGER NOT NULL DEFAULT 0,
  remaining      INTEGER,              -- files still to upload after a partial push
  reason         TEXT                  -- why a failed push stopped: 'not_configured', 'refused', 'unreachable' or 'failed'
);
CREATE INDEX offsite_runs_started ON offsite_runs (started_at);
