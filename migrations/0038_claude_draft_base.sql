-- Keep the chapter text an AI draft began from so its original comparison stays available.
ALTER TABLE claude_drafts ADD COLUMN base_text_key TEXT;
