-- Keep the agents, publishers and magazines a writer may submit a novel to.
CREATE TABLE recipients (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  kind          TEXT NOT NULL,             -- 'agent', 'publisher', 'magazine', 'competition' or 'other'
  name          TEXT NOT NULL,             -- the person or the publication
  organisation  TEXT NOT NULL DEFAULT '',  -- agency or imprint
  submit_at     TEXT NOT NULL DEFAULT '',  -- a web address, an email address or any words
  wants_query   INTEGER NOT NULL DEFAULT 1,
  wants_synopsis INTEGER NOT NULL DEFAULT 0,
  sample_unit   TEXT NOT NULL DEFAULT '',  -- 'chapters', 'pages', 'words' or '' for none
  sample_amount INTEGER,                   -- NULL when sample_unit is ''
  response_days INTEGER,                   -- how long they usually take; NULL for unknown
  no_reply_means_no INTEGER NOT NULL DEFAULT 0,
  exclusive     INTEGER NOT NULL DEFAULT 0, -- wants to be the only one reading
  closed        INTEGER NOT NULL DEFAULT 0, -- not open to submissions right now
  notes         TEXT NOT NULL DEFAULT '',  -- guidelines, what they like, markdown
  position      INTEGER NOT NULL,          -- the writer's order in the list
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX idx_recipients_project ON recipients(project_id, position);
