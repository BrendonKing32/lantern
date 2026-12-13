-- Remember each import so a retried request returns its first result instead of importing twice.
CREATE TABLE imports (
  id          TEXT PRIMARY KEY,           -- the client's import id
  project_id  TEXT NOT NULL REFERENCES projects(id),
  input_hash  TEXT NOT NULL,              -- SHA-256 of the request body
  chapters    INTEGER NOT NULL,
  words       INTEGER NOT NULL,
  first_chapter_id TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
