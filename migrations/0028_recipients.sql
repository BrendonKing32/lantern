-- Keep the agents, publishers and magazines a writer may submit a novel to.
CREATE TABLE recipients (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  kind            TEXT NOT NULL,
  name            TEXT NOT NULL,
  organisation    TEXT NOT NULL DEFAULT '',
  submit_at       TEXT NOT NULL DEFAULT '',
  wants_query     INTEGER NOT NULL DEFAULT 1,
  wants_synopsis  INTEGER NOT NULL DEFAULT 0,
  sample_unit     TEXT NOT NULL DEFAULT '',
  sample_amount  INTEGER,
  response_days   INTEGER,
  no_reply_means_no INTEGER NOT NULL DEFAULT 0,
  exclusive       INTEGER NOT NULL DEFAULT 0,
  closed          INTEGER NOT NULL DEFAULT 0,
  notes           TEXT NOT NULL DEFAULT '',
  position        INTEGER NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
);
CREATE INDEX idx_recipients_project ON recipients(project_id, position);
