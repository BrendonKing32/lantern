-- Lantern: how a series' Story Guide entries relate to each other, shown read-only in every novel of the series. As in a novel's guide, every read checks that both ends are live.
CREATE TABLE series_entry_relationships (
  id         TEXT PRIMARY KEY,
  series_id  TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  from_id    TEXT NOT NULL REFERENCES series_entries(id) ON DELETE CASCADE,
  to_id      TEXT NOT NULL REFERENCES series_entries(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  back_label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_series_entry_relationships_series ON series_entry_relationships(series_id);
