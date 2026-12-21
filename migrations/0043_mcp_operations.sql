-- Keep connector retries from making a second scene card, note, task or Story Guide entry.
CREATE TABLE mcp_operations (
  project_id   TEXT NOT NULL REFERENCES projects(id),
  operation_id TEXT NOT NULL,
  tool         TEXT NOT NULL,
  input_hash   TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  result_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (project_id, operation_id)
);
