-- Lantern: how a novel's Story Guide entries relate to each other and to its series' entries. Entries are deleted by setting deleted_at, so every read checks that both ends are live.
CREATE TABLE entry_relationships (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_id            TEXT NOT NULL REFERENCES bible_entries(id) ON DELETE CASCADE,
  to_entry_id        TEXT REFERENCES bible_entries(id) ON DELETE CASCADE,
  to_series_entry_id TEXT REFERENCES series_entries(id) ON DELETE CASCADE,
  label              TEXT NOT NULL,
  back_label         TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  CHECK ((to_entry_id IS NULL) <> (to_series_entry_id IS NULL))
);
CREATE INDEX idx_entry_relationships_project ON entry_relationships(project_id);
