-- Lantern: story lines the writer follows through a novel, and the scene cards that carry each one. A later migration that rebuilds scenes must copy scene_threads out and back: dropping the old table cascades to it.
CREATE TABLE plot_threads (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_plot_threads_project ON plot_threads(project_id, position);
CREATE UNIQUE INDEX idx_plot_threads_name ON plot_threads(project_id, name COLLATE NOCASE);

CREATE TABLE scene_threads (
  scene_id  TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES plot_threads(id) ON DELETE CASCADE,
  resolves  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scene_id, thread_id)
);
CREATE INDEX idx_scene_threads_thread ON scene_threads(thread_id);
