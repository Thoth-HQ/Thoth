ALTER TABLE user_preferences
    ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'user_preferences'::regclass AND conname = 'user_preferences_language_check') THEN
        ALTER TABLE user_preferences ADD CONSTRAINT user_preferences_language_check CHECK (language IN ('en', 'zh'));
    END IF;
END $$;

ALTER TABLE user_favorite_examples
    ADD COLUMN IF NOT EXISTS zh TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'user_favorite_examples'::regclass AND conname = 'user_favorite_examples_zh_check') THEN
        ALTER TABLE user_favorite_examples ADD CONSTRAINT user_favorite_examples_zh_check CHECK (char_length(zh) <= 500);
    END IF;
END $$;
