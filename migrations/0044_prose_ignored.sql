-- Lantern: words the writer told a prose lens to leave alone, for each novel.
-- They go with the novel, so a backup made before this table existed can still be restored.
CREATE TABLE prose_ignored (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  lens       TEXT NOT NULL,
  word       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, lens, word)
);
