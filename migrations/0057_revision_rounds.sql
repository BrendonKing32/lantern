-- Lantern: passes through a novel with one aim, each compared with the milestone saved when it began.
CREATE TABLE revision_rounds (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  cut_percent  INTEGER,                       -- NULL when the aim isn't length
  milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  start_words  INTEGER NOT NULL,
  end_words    INTEGER,
  started_at   TEXT NOT NULL,
  finished_at  TEXT
);
CREATE UNIQUE INDEX idx_revision_rounds_open ON revision_rounds(project_id) WHERE finished_at IS NULL;

CREATE TABLE revision_round_chapters (
  round_id   TEXT NOT NULL REFERENCES revision_rounds(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  done_at    TEXT NOT NULL,
  PRIMARY KEY (round_id, chapter_id)
);
