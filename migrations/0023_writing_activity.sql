-- Record successful author saves for writing-time analytics.
CREATE TABLE writing_activity (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id),
  chapter_id  TEXT NOT NULL REFERENCES chapters(id),
  occurred_at TEXT NOT NULL,
  day         TEXT NOT NULL,
  local_hour  INTEGER NOT NULL,
  local_weekday INTEGER NOT NULL,
  words       INTEGER NOT NULL DEFAULT 0,
  revised     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_writing_activity_project_day ON writing_activity(project_id, day);
