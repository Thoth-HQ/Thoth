CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS decks (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_public BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_deck_settings (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  deck_id BIGINT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  daily_new_limit INT NOT NULL DEFAULT 20 CHECK (daily_new_limit > 0),
  daily_review_limit INT NOT NULL DEFAULT 100 CHECK (daily_review_limit > 0),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  hide_article_before_answer BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, deck_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_deck_single_active ON user_deck_settings(user_id) WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS words (
  id BIGSERIAL PRIMARY KEY,
  lemma TEXT NOT NULL UNIQUE,
  syllables TEXT,
  variants JSONB NOT NULL DEFAULT '[]',
  is_reflexive BOOLEAN NOT NULL DEFAULT FALSE,
  ipa TEXT,
  pos TEXT,
  poses JSONB NOT NULL DEFAULT '[]',
  article TEXT,
  plural TEXT,
  conjugations JSONB,
  senses JSONB NOT NULL,
  examples JSONB NOT NULL,
  collocations JSONB,
  derivatives JSONB,
  morphology JSONB,
  synonyms JSONB,
  audio_word_url TEXT
);

CREATE TABLE IF NOT EXISTS deck_words (
  deck_id BIGINT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (deck_id, word_id)
);
CREATE INDEX IF NOT EXISTS idx_deck_words_order ON deck_words(deck_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_deck_words_word ON deck_words(word_id, deck_id);

CREATE TABLE IF NOT EXISTS user_progress (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'learned', 'mastered')),
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  fsrs_card JSONB,
  due_at TIMESTAMPTZ,
  reps INT NOT NULL DEFAULT 0,
  lapses INT NOT NULL DEFAULT 0,
  last_review_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, word_id)
);
CREATE INDEX IF NOT EXISTS idx_progress_user_due ON user_progress(user_id, due_at) WHERE status = 'learned';
CREATE INDEX IF NOT EXISTS idx_progress_user_fav ON user_progress(user_id, updated_at DESC) WHERE is_favorite = TRUE;
CREATE INDEX IF NOT EXISTS idx_progress_user_mastered ON user_progress(user_id, updated_at DESC) WHERE status = 'mastered';

CREATE TABLE IF NOT EXISTS review_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id BIGINT NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('learn', 'review')),
  rating TEXT NOT NULL CHECK (rating IN ('good', 'hard', 'again')),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_review_logs_user_time ON review_logs(user_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_logs_word ON review_logs(word_id);

CREATE TABLE IF NOT EXISTS daily_checkins (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkin_date DATE NOT NULL,
  learned_count INT NOT NULL DEFAULT 0,
  reviewed_count INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, checkin_date)
);

CREATE TABLE IF NOT EXISTS dict_entries (
  lemma TEXT PRIMARY KEY,
  ipa TEXT,
  pos TEXT,
  article TEXT,
  en_meaning TEXT,
  entries JSONB NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS dict_forms (
  form TEXT NOT NULL,
  lemma TEXT NOT NULL REFERENCES dict_entries(lemma) ON DELETE CASCADE,
  PRIMARY KEY (form, lemma)
);
CREATE INDEX IF NOT EXISTS idx_dict_forms_form ON dict_forms(form);
CREATE INDEX IF NOT EXISTS idx_dict_forms_lemma ON dict_forms(lemma);
