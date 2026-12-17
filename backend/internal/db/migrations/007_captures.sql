CREATE TABLE IF NOT EXISTS user_captures (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  image_path TEXT NOT NULL CHECK (char_length(image_path) BETWEEN 1 AND 255),
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('packaging','street_sign','menu','document','other')),
  extracted_text TEXT NOT NULL DEFAULT '' CHECK (char_length(extracted_text) <= 4000),
  context TEXT NOT NULL DEFAULT '' CHECK (char_length(context) <= 1000),
  enhanced BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id,id)
);
CREATE INDEX IF NOT EXISTS idx_captures_recent ON user_captures(user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_captures_category ON user_captures(user_id,category,created_at DESC,id DESC);

CREATE TABLE IF NOT EXISTS capture_words (
  capture_id BIGINT NOT NULL REFERENCES user_captures(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lemma TEXT NOT NULL CHECK (char_length(lemma) BETWEEN 1 AND 100),
  word_id BIGINT REFERENCES words(id) ON DELETE SET NULL,
  surface_form TEXT NOT NULL DEFAULT '' CHECK (char_length(surface_form) <= 100),
  context_sentence TEXT NOT NULL DEFAULT '' CHECK (char_length(context_sentence) <= 500),
  in_words BOOLEAN NOT NULL DEFAULT FALSE,
  added_deck_id BIGINT REFERENCES decks(id) ON DELETE SET NULL,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (capture_id,lemma),
  FOREIGN KEY (user_id,capture_id) REFERENCES user_captures(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_capture_words_user_word ON capture_words(user_id,word_id,capture_id DESC) WHERE word_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_capture_words_deck ON capture_words(added_deck_id) WHERE added_deck_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_capture_words_word ON capture_words(word_id) WHERE word_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS capture_daily_usage (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  usage_date DATE NOT NULL,
  enhance_count INT NOT NULL DEFAULT 0 CHECK (enhance_count >= 0),
  PRIMARY KEY (user_id,usage_date)
);
