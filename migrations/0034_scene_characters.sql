-- Let writers tag who appears in each scene for Book analytics.
ALTER TABLE scenes ADD COLUMN characters TEXT NOT NULL DEFAULT '';
