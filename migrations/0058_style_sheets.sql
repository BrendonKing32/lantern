-- Lantern: a novel's own style rules, and the names kept out of its style sheet.
CREATE TABLE style_sheets (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  rules      TEXT NOT NULL DEFAULT '',
  hidden     TEXT NOT NULL DEFAULT '[]',   -- JSON: entry ids, and {"id","alias"} for one other name
  version    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
