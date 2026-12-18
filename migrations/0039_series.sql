-- Series: ordered groups of the writer's novels, with storage for a series-level Story Guide.

CREATE TABLE series (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  position    INTEGER NOT NULL,          -- shelf order among series
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- One row per novel in a series. The primary key keeps a novel in at most one series.
-- A soft-deleted novel keeps its row, so it returns to the same place when restored.
CREATE TABLE series_books (
  project_id  TEXT PRIMARY KEY REFERENCES projects(id),
  series_id   TEXT NOT NULL REFERENCES series(id),
  position    INTEGER NOT NULL,          -- book order within the series
  added_at    TEXT NOT NULL
);

CREATE INDEX idx_series_books_series ON series_books(series_id, position);

-- The series Story Guide, shaped like bible_entries so the same code can serve both.
CREATE TABLE series_entries (
  id          TEXT PRIMARY KEY,
  series_id   TEXT NOT NULL REFERENCES series(id),
  kind        TEXT NOT NULL,             -- 'character', 'place', 'thing' or 'note'
  name        TEXT NOT NULL,
  aliases     TEXT NOT NULL DEFAULT '[]', -- JSON array of other names [[links]] may use
  body        TEXT NOT NULL DEFAULT '',   -- markdown notes
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);

CREATE INDEX idx_series_entries_series ON series_entries(series_id, kind, name);
