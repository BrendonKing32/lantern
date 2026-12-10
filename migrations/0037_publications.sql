-- Keep publication pages and settings outside chapters and writing counts.
CREATE TABLE publications (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  title_page TEXT NOT NULL DEFAULT '',
  copyright TEXT NOT NULL DEFAULT '',
  dedication TEXT NOT NULL DEFAULT '',
  epigraph TEXT NOT NULL DEFAULT '',
  acknowledgements TEXT NOT NULL DEFAULT '',
  about_author TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  series TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'en',
  trim TEXT NOT NULL DEFAULT '6x9',
  cover_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1
);
