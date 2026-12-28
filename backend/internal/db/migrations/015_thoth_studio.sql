ALTER TABLE words ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'curated'
    CONSTRAINT words_source_check CHECK (source IN ('curated', 'promoted'));

ALTER TABLE user_favorite_examples
    DROP CONSTRAINT IF EXISTS user_favorite_examples_source_type_check,
    ADD COLUMN IF NOT EXISTS source_title TEXT NOT NULL DEFAULT '' CHECK (char_length(source_title) <= 200),
    ADD COLUMN IF NOT EXISTS source_url TEXT NOT NULL DEFAULT '' CHECK (char_length(source_url) <= 500);
ALTER TABLE user_favorite_examples ADD CONSTRAINT user_favorite_examples_source_type_check
    CHECK (source_type IN ('word_example', 'corpus', 'manual', 'studio'));

CREATE TABLE IF NOT EXISTS studio_media_items (
    id BIGSERIAL PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('nos_mt', 'nos_news')),
    external_id TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    published_at TIMESTAMPTZ NOT NULL,
    duration_sec INT CHECK (duration_sec IS NULL OR duration_sec >= 0),
    youtube_id TEXT,
    summary TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS studio_feed ON studio_media_items (source, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS studio_channel ON studio_media_items (source, channel, published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS user_studio_progress (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_item_id BIGINT NOT NULL REFERENCES studio_media_items(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'in_progress', 'done')),
    progress_sec INT NOT NULL DEFAULT 0 CHECK (progress_sec >= 0),
    scroll_ratio REAL NOT NULL DEFAULT 0 CHECK (scroll_ratio BETWEEN 0 AND 1),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, media_item_id)
);
