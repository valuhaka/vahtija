-- vote_text holds the text of the attachments vote extraction reads, per
-- file, not votes: name it for what it is.
ALTER TABLE IF EXISTS vote_text RENAME TO attachment_text;
