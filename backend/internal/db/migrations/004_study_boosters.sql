CREATE INDEX IF NOT EXISTS idx_progress_user_weak
  ON user_progress (user_id, consecutive_lapses DESC, updated_at DESC, word_id)
  WHERE status = 'learned' AND consecutive_lapses >= 2;

ALTER TABLE review_logs ADD COLUMN IF NOT EXISTS client_reviewed_at TIMESTAMPTZ;
ALTER TABLE review_logs ADD COLUMN IF NOT EXISTS duration_ms INT;
ALTER TABLE daily_checkins ADD COLUMN IF NOT EXISTS study_seconds INT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'review_logs'::regclass AND conname = 'review_logs_duration_ms_check') THEN
    ALTER TABLE review_logs ADD CONSTRAINT review_logs_duration_ms_check
      CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 600000));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'daily_checkins'::regclass AND conname = 'daily_checkins_study_seconds_check') THEN
    ALTER TABLE daily_checkins ADD CONSTRAINT daily_checkins_study_seconds_check CHECK (study_seconds >= 0);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  auto_play TEXT NOT NULL DEFAULT 'all' CHECK (auto_play IN ('all', 'off')),
  article_colors BOOLEAN NOT NULL DEFAULT TRUE,
  syllable_breaks BOOLEAN NOT NULL DEFAULT TRUE,
  review_batch_size INT NOT NULL DEFAULT 0 CHECK (review_batch_size IN (0, 10, 20, 50)),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_word_notes (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  note TEXT NOT NULL CHECK (char_length(note) > 0 AND char_length(note) <= 1000),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, word_id)
);
CREATE INDEX IF NOT EXISTS idx_user_word_notes_word ON user_word_notes (word_id);
CREATE INDEX IF NOT EXISTS idx_user_word_notes_user_updated ON user_word_notes (user_id, updated_at DESC, word_id);

CREATE TABLE IF NOT EXISTS user_favorite_examples (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id BIGINT REFERENCES words(id) ON DELETE SET NULL,
  nl TEXT NOT NULL CHECK (char_length(nl) > 0 AND char_length(nl) <= 500),
  en TEXT NOT NULL DEFAULT '' CHECK (char_length(en) <= 500),
  audio_url TEXT,
  source_type TEXT NOT NULL DEFAULT 'word_example' CHECK (source_type IN ('word_example', 'corpus', 'manual')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, nl)
);
CREATE INDEX IF NOT EXISTS idx_user_fav_examples_user_created ON user_favorite_examples (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_user_fav_examples_word ON user_favorite_examples (word_id) WHERE word_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS sprint_sessions (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL,
  total INT NOT NULL CHECK (total >= 0 AND total <= 500),
  correct INT NOT NULL CHECK (correct >= 0 AND correct <= total),
  duration_ms INT NOT NULL CHECK (duration_ms >= 0 AND duration_ms <= 600000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, operation_key)
);
