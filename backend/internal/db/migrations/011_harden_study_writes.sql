ALTER TABLE users ADD COLUMN IF NOT EXISTS learn_session_version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE user_progress ADD COLUMN IF NOT EXISTS schedule_version BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_study_operations_created_at ON study_operations(created_at);
CREATE INDEX IF NOT EXISTS idx_sprint_sessions_created_at ON sprint_sessions(created_at);
