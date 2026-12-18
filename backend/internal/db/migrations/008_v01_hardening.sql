CREATE INDEX IF NOT EXISTS idx_dict_forms_lower_lemma_form ON dict_forms (lower(lemma), form);

ALTER TABLE study_operations ADD COLUMN IF NOT EXISTS request_hash TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS capture_commit_operations (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL,
  capture_id BIGINT NOT NULL,
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, operation_key)
);

CREATE TABLE IF NOT EXISTS capture_pending_deletes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL,
  image_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
