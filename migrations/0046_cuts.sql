-- Lantern: passages the writer set aside from a novel, kept until they're put back or deleted.
CREATE TABLE cuts (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id    TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  chapter_title TEXT NOT NULL,
  body          TEXT NOT NULL,
  word_count    INTEGER NOT NULL,
  note          TEXT NOT NULL DEFAULT '',
  put_back_at   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_cuts_project ON cuts(project_id, created_at);
