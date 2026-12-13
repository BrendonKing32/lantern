-- Keep a novel's query letters and synopses, with their own History, apart from the chapters.
CREATE TABLE letters (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id),
  kind        TEXT NOT NULL,           -- 'query', 'synopsis' or 'other'
  name        TEXT NOT NULL,           -- "Query letter", "One-page synopsis"
  word_count  INTEGER NOT NULL DEFAULT 0,
  version     INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);
CREATE INDEX idx_letters_project ON letters(project_id, position);

CREATE TABLE letter_snapshots (
  id          TEXT PRIMARY KEY,
  letter_id   TEXT NOT NULL REFERENCES letters(id),
  version     INTEGER NOT NULL,
  word_count  INTEGER NOT NULL,
  reason      TEXT NOT NULL,           -- 'auto', 'restore', 'conflict' or 'sent'
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_letter_snapshots ON letter_snapshots(letter_id, created_at);
