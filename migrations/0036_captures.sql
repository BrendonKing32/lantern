-- Remember each quick capture from the shelf so a retried request returns the note or card it made instead of making another.
CREATE TABLE captures (
  id          TEXT PRIMARY KEY,           -- the client's capture id
  project_id  TEXT NOT NULL REFERENCES projects(id),
  input_hash  TEXT NOT NULL,              -- SHA-256 of the submitted kind, title and text
  kind        TEXT NOT NULL CHECK (kind IN ('note', 'scene')),
  object_id   TEXT NOT NULL,              -- the Story Guide entry or scene card it made
  created_at  TEXT NOT NULL
);
