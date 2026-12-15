CREATE TABLE IF NOT EXISTS study_operations (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, operation_key)
);
CREATE INDEX IF NOT EXISTS idx_study_operations_word ON study_operations(word_id);
