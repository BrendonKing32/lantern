-- Lantern: the first and last chapters in which a relationship holds. NULL means from the start, or to the end.
ALTER TABLE entry_relationships ADD COLUMN from_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
ALTER TABLE entry_relationships ADD COLUMN until_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
