-- Lantern: clues, secrets and promises, and the scene cards that plant, repeat or pay off each one. A later
-- migration that rebuilds scenes must copy scene_payoffs, or dropping the old table deletes its rows.
CREATE TABLE payoffs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  left_open    INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_payoffs_name ON payoffs(project_id, name COLLATE NOCASE);

CREATE TABLE scene_payoffs (
  scene_id  TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  payoff_id TEXT NOT NULL REFERENCES payoffs(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('plant', 'remind', 'pay')),
  PRIMARY KEY (scene_id, payoff_id)
);
CREATE INDEX idx_scene_payoffs_payoff ON scene_payoffs(payoff_id);
