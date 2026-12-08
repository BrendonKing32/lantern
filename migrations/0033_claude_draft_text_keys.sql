-- Each AI draft version keeps its text in its own R2 object, so a reader never pairs a draft version with another version's text.
-- NULL means the draft's text is still at the older shared key, claude-draft.md next to the chapter.
ALTER TABLE claude_drafts ADD COLUMN text_key TEXT;
