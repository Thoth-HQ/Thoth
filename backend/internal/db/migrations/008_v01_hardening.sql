CREATE INDEX IF NOT EXISTS idx_dict_forms_lower_lemma_form ON dict_forms (lower(lemma), form);

ALTER TABLE study_operations ADD COLUMN IF NOT EXISTS request_hash TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS capture_commit_operations (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL,
  capture_id BIGINT NOT NULL,
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, operation_key),
  FOREIGN KEY (user_id, capture_id) REFERENCES user_captures(user_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_capture_commit_ops_capture ON capture_commit_operations (user_id, capture_id);
CREATE INDEX IF NOT EXISTS idx_user_fav_examples_user_id ON user_favorite_examples (user_id, id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'capture_commit_operations'::regclass
      AND contype = 'f'
      AND conkey = ARRAY[
        (SELECT attnum FROM pg_attribute WHERE attrelid = 'capture_commit_operations'::regclass AND attname = 'user_id'),
        (SELECT attnum FROM pg_attribute WHERE attrelid = 'capture_commit_operations'::regclass AND attname = 'capture_id')
      ]::smallint[]
  ) THEN
    DELETE FROM capture_commit_operations c
    WHERE NOT EXISTS (SELECT 1 FROM user_captures uc WHERE uc.user_id = c.user_id AND uc.id = c.capture_id);
    ALTER TABLE capture_commit_operations
      ADD CONSTRAINT capture_commit_operations_user_capture_fkey
      FOREIGN KEY (user_id, capture_id) REFERENCES user_captures(user_id, id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS capture_pending_deletes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL,
  image_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
