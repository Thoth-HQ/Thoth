ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS demo_session_version INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_demo_session_version_check') THEN
        ALTER TABLE users ADD CONSTRAINT users_demo_session_version_check CHECK (demo_session_version >= 1);
    END IF;
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_demo_role_check') THEN
        ALTER TABLE users ADD CONSTRAINT users_demo_role_check CHECK (NOT is_demo OR role = 'user');
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_demo ON users (is_demo) WHERE is_demo = TRUE;
