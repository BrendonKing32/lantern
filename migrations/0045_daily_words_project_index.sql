-- Lantern: the primary key (day, project_id) can't serve per-novel lookups, so index daily_words by novel, then day.
CREATE INDEX idx_daily_words_project ON daily_words(project_id, day);
