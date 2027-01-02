-- Questions a review link asks its readers, and what they answered.
CREATE TABLE share_questions (
  id         TEXT PRIMARY KEY,
  share_id   TEXT NOT NULL REFERENCES project_shares(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,  -- NULL: the end of the book
  body       TEXT NOT NULL,
  position   INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_share_questions_share ON share_questions(share_id, position);
CREATE INDEX idx_share_questions_chapter ON share_questions(chapter_id);

CREATE TABLE share_answers (
  question_id  TEXT NOT NULL REFERENCES share_questions(id) ON DELETE CASCADE,
  answer_key   TEXT NOT NULL,             -- random, made by the reader's browser for answers only
  display_name TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL,
  resolved_at  TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (question_id, answer_key)
);

-- When answers were sent in the last hour. A changed answer stays one row above but counts again
-- toward the link's hourly limit. Says nothing of which question or which reader.
CREATE TABLE share_answer_writes (
  id         TEXT PRIMARY KEY,
  share_id   TEXT NOT NULL REFERENCES project_shares(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_share_answer_writes_share ON share_answer_writes(share_id, created_at);
