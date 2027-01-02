-- Lantern: words and phrases the writer wants the My words lens to mark, in every novel.
CREATE TABLE lens_words (
  word       TEXT PRIMARY KEY,   -- lowercased, single spaces
  created_at TEXT NOT NULL
);
