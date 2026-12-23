-- 003_chat_seq.sql
-- Non-destructive addition of monotonically increasing seq to chat_messages
-- for deterministic replay and deduplication on reconnect.

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS seq BIGSERIAL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_seq
  ON chat_messages (match_id, seq);
