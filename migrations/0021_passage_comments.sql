-- Let readers' passage comments live with margin notes, and let feedback be resolved.
ALTER TABLE margin_notes ADD COLUMN share_id TEXT REFERENCES project_shares(id);
ALTER TABLE margin_notes ADD COLUMN reader_name TEXT NOT NULL DEFAULT '';
ALTER TABLE share_comments ADD COLUMN resolved_at TEXT;
CREATE INDEX idx_margin_notes_share ON margin_notes(share_id);
