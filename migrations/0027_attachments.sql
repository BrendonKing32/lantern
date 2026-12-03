-- Keep the images and PDFs a writer attaches to story guide entries and scene cards.
CREATE TABLE attachments (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  entry_id      TEXT REFERENCES bible_entries(id),
  scene_id      TEXT REFERENCES scenes(id),
  name          TEXT NOT NULL,
  caption       TEXT NOT NULL DEFAULT '',
  content_type  TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  width         INTEGER,
  height        INTEGER,
  has_thumb     INTEGER NOT NULL DEFAULT 0,
  position      INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  CHECK ((entry_id IS NULL) <> (scene_id IS NULL))
);
CREATE INDEX idx_attachments_entry ON attachments(entry_id, position);
CREATE INDEX idx_attachments_scene ON attachments(scene_id, position);
CREATE INDEX idx_attachments_project ON attachments(project_id);
