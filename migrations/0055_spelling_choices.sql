-- Lantern: which of two spellings the writer keeps in a novel. keep is NULL when both are right.
CREATE TABLE spelling_choices (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pair       TEXT NOT NULL,   -- the two spellings, lowercased, in order, with a line break between
  keep       TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, pair)
);
