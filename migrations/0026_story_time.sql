-- Let a scene card say when it happens in the story, and how long it lasts.
ALTER TABLE scenes ADD COLUMN story_time TEXT NOT NULL DEFAULT '';
ALTER TABLE scenes ADD COLUMN story_duration TEXT NOT NULL DEFAULT '';
-- Parsed from story_time and story_duration by shared/storyTime.ts; NULL when they can't be read.
ALTER TABLE scenes ADD COLUMN story_kind TEXT;          -- 'date' or 'day'
ALTER TABLE scenes ADD COLUMN story_at INTEGER;         -- minutes since 0001-01-01, or since the start of Day 1
ALTER TABLE scenes ADD COLUMN story_precision TEXT;     -- 'day', 'part' or 'minute'
ALTER TABLE scenes ADD COLUMN story_minutes INTEGER;    -- parsed duration in minutes
CREATE INDEX idx_scenes_story ON scenes(project_id, story_kind, story_at);
