-- Record how far anonymous readers of a review link got in each chapter.
CREATE TABLE share_progress (
  share_id    TEXT NOT NULL REFERENCES project_shares(id),
  reader_key  TEXT NOT NULL,
  reader_no   INTEGER NOT NULL,          -- 1, 2, 3… per link, in order first seen
  chapter_id  TEXT NOT NULL,
  furthest    INTEGER NOT NULL DEFAULT 0,  -- character offset
  length      INTEGER NOT NULL,            -- served text length when last updated
  stopped_at  INTEGER,                     -- offset of the reader's stop marker
  stop_excerpt TEXT NOT NULL DEFAULT '',   -- first 80 characters of that paragraph
  stop_note   TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (share_id, reader_key, chapter_id)
);
CREATE INDEX idx_share_progress_share ON share_progress(share_id, chapter_id);

-- The progress and stop endpoints share a limit per link per hour; this counts requests.
CREATE TABLE share_progress_requests (
  share_id TEXT NOT NULL REFERENCES project_shares(id),
  hour     TEXT NOT NULL,                -- UTC hour, e.g. 2026-11-29T20
  count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (share_id, hour)
);
