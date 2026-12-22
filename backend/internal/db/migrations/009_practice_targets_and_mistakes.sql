CREATE TABLE IF NOT EXISTS learning_targets (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('word', 'form', 'phrase', 'grammar')),
  word_id BIGINT REFERENCES words(id) ON DELETE CASCADE,
  target_key TEXT NOT NULL UNIQUE CHECK (char_length(target_key) BETWEEN 1 AND 160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((kind IN ('word', 'form') AND word_id IS NOT NULL)
      OR (kind = 'grammar' AND word_id IS NULL) OR kind = 'phrase')
);
CREATE INDEX IF NOT EXISTS idx_learning_targets_word ON learning_targets (word_id) WHERE word_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS practice_attempts (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL CHECK (char_length(operation_key) BETWEEN 1 AND 128),
  request_hash TEXT NOT NULL DEFAULT '',
  target_id BIGINT NOT NULL REFERENCES learning_targets(id) ON DELETE CASCADE,
  skill TEXT NOT NULL CHECK (skill IN ('article', 'spelling', 'conjugation', 'cloze', 'word_order', 'listening')),
  exercise_type TEXT NOT NULL CHECK (exercise_type IN ('choice', 'typing', 'cloze', 'token_order')),
  prompt_hash TEXT NOT NULL CHECK (char_length(prompt_hash) BETWEEN 1 AND 128),
  correct BOOLEAN NOT NULL,
  hint_used BOOLEAN NOT NULL DEFAULT FALSE,
  error_code TEXT NOT NULL DEFAULT '' CHECK (char_length(error_code) <= 64),
  duration_ms INT CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 600000)),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  response JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(response) = 'object'),
  PRIMARY KEY (user_id, operation_key)
);
CREATE INDEX IF NOT EXISTS idx_practice_attempts_user_target ON practice_attempts (user_id, target_id, skill, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_practice_attempts_target ON practice_attempts (target_id);

CREATE TABLE IF NOT EXISTS user_mistakes (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id BIGINT NOT NULL REFERENCES learning_targets(id) ON DELETE CASCADE,
  skill TEXT NOT NULL CHECK (skill IN ('article', 'spelling', 'conjugation', 'cloze', 'word_order', 'listening')),
  state TEXT NOT NULL CHECK (state IN ('open', 'clearing', 'resolved', 'dismissed')),
  last_error_code TEXT NOT NULL DEFAULT '' CHECK (char_length(last_error_code) <= 64),
  last_prompt_hash TEXT NOT NULL DEFAULT '' CHECK (char_length(last_prompt_hash) <= 128),
  sample_prompt JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(sample_prompt) = 'object'),
  lapse_count INT NOT NULL DEFAULT 1 CHECK (lapse_count >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, target_id, skill)
);
CREATE INDEX IF NOT EXISTS idx_user_mistakes_active ON user_mistakes (user_id, updated_at DESC, target_id, skill)
  WHERE state IN ('open', 'clearing');
CREATE INDEX IF NOT EXISTS idx_user_mistakes_target ON user_mistakes (target_id);

ALTER TABLE user_favorite_examples ADD COLUMN IF NOT EXISTS target_forms JSONB NOT NULL DEFAULT '[]';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'user_favorite_examples'::regclass
                 AND conname = 'user_favorite_examples_target_forms_check') THEN
    ALTER TABLE user_favorite_examples ADD CONSTRAINT user_favorite_examples_target_forms_check
      CHECK (jsonb_typeof(target_forms) = 'array');
  END IF;
END $$;
