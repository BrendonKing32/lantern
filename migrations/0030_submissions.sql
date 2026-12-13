-- Record each time a novel is sent out, what went, and every reply.
CREATE TABLE submissions (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  recipient_id    TEXT NOT NULL REFERENCES recipients(id),
  follows_id      TEXT REFERENCES submissions(id), -- the submission whose request this answers
  sent_on         TEXT NOT NULL,                   -- YYYY-MM-DD, the writer's day
  reply_due       TEXT,                            -- YYYY-MM-DD, NULL for no reminder
  exclusive       INTEGER NOT NULL DEFAULT 0,
  milestone_id    TEXT,                            -- kept even after the milestone is deleted
  milestone_name  TEXT NOT NULL DEFAULT '',
  sample          TEXT NOT NULL DEFAULT '',        -- as sent: "First 3 chapters", "Full manuscript"
  query_snapshot_id    TEXT,                       -- letter_snapshots row, reason 'sent'
  synopsis_snapshot_id TEXT,
  other_snapshot_ids   TEXT NOT NULL DEFAULT '[]', -- JSON array, for 'other' letters
  note            TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'waiting', -- derived, see 6.2; stored for queries
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
);
CREATE INDEX idx_submissions_project ON submissions(project_id, sent_on);
CREATE INDEX idx_submissions_open ON submissions(status, reply_due);

CREATE TABLE submission_replies (
  id             TEXT PRIMARY KEY,
  submission_id  TEXT NOT NULL REFERENCES submissions(id),
  kind           TEXT NOT NULL,  -- 'request', 'rejection', 'offer', 'no_reply', 'withdrawn' or 'nudge'
  on_day         TEXT NOT NULL,  -- YYYY-MM-DD
  note           TEXT NOT NULL DEFAULT '',  -- "Asked for the full", "Personal: loved the voice"
  created_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE INDEX idx_replies_submission ON submission_replies(submission_id, on_day);
