-- Lantern: one line the writer leaves for the next time they open a novel, and the chapter it was written in.
CREATE TABLE next_notes (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
