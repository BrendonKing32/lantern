-- Save chapter checks and completion states so the Revision pass stays in sync across devices.

CREATE TABLE chapter_checks (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  chapter_id TEXT NOT NULL REFERENCES chapters(id),
  result     TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_chapter_checks_chapter ON chapter_checks(chapter_id, created_at);

CREATE TABLE revision_check_done (
  project_id     TEXT NOT NULL REFERENCES projects(id),
  check_id       TEXT NOT NULL,
  finding_index  INTEGER NOT NULL CHECK (finding_index >= 0),
  done_at        TEXT NOT NULL,
  PRIMARY KEY (project_id, check_id, finding_index)
);
