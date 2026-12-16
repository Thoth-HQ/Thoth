ALTER TABLE decks ADD COLUMN IF NOT EXISTS series TEXT NOT NULL DEFAULT 'frequency-dutch';
ALTER TABLE decks ADD COLUMN IF NOT EXISTS level TEXT NOT NULL DEFAULT 'b1-b2';
ALTER TABLE decks ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'anki';
ALTER TABLE decks ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE decks ADD COLUMN IF NOT EXISTS content_version INT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'decks'::regclass AND conname = 'decks_level_check') THEN
    ALTER TABLE decks ADD CONSTRAINT decks_level_check
      CHECK (level IN ('a0','a1','a2','b1','b2','c1','c2','a0-a1','b1-b2','c1-c2','mixed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'decks'::regclass AND conname = 'decks_source_type_check') THEN
    ALTER TABLE decks ADD CONSTRAINT decks_source_type_check CHECK (source_type IN ('anki','csv','curated','user'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'decks'::regclass AND conname = 'decks_content_version_check') THEN
    ALTER TABLE decks ADD CONSTRAINT decks_content_version_check CHECK (content_version >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'decks'::regclass AND conname = 'decks_visibility_owner_check') THEN
    ALTER TABLE decks ADD CONSTRAINT decks_visibility_owner_check
      CHECK ((is_public = TRUE AND owner_user_id IS NULL) OR (is_public = FALSE AND owner_user_id IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_decks_owner ON decks (owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_decks_public_series_level ON decks (series, level, id) WHERE is_public = TRUE;

ALTER TABLE deck_words ADD COLUMN IF NOT EXISTS section TEXT NOT NULL DEFAULT '';
ALTER TABLE user_progress ADD COLUMN IF NOT EXISTS consecutive_lapses INT NOT NULL DEFAULT 0;
ALTER TABLE user_progress ADD COLUMN IF NOT EXISTS sync_seq BIGINT NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'user_progress'::regclass AND conname = 'user_progress_consecutive_lapses_check') THEN
    ALTER TABLE user_progress ADD CONSTRAINT user_progress_consecutive_lapses_check CHECK (consecutive_lapses >= 0);
  END IF;
END $$;

CREATE SEQUENCE IF NOT EXISTS user_progress_sync_seq AS BIGINT;
UPDATE user_progress SET sync_seq = nextval('user_progress_sync_seq') WHERE sync_seq = 0;
CREATE INDEX IF NOT EXISTS idx_progress_user_sync_seq ON user_progress (user_id, sync_seq) WHERE sync_seq > 0;
