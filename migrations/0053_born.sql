-- Lantern: when a character was born, in the writer's words, so their age can be worked out in each scene.
ALTER TABLE bible_entries ADD COLUMN born TEXT NOT NULL DEFAULT '';
ALTER TABLE series_entries ADD COLUMN born TEXT NOT NULL DEFAULT '';
