-- Lantern: each novel's grammar-check dictionary and ignored problems, so every
-- device checks the novel the same way.

CREATE TABLE grammar_words (
  project_id TEXT NOT NULL REFERENCES projects(id),
  word       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, word)
);

-- Harper's context hashes of ignored problems: unsigned 64-bit numbers, kept as
-- decimal text because they don't fit in a JavaScript number.
CREATE TABLE grammar_ignored (
  project_id TEXT NOT NULL REFERENCES projects(id),
  hash       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, hash)
);
