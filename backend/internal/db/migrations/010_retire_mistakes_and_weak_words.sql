DROP TABLE IF EXISTS user_mistakes, practice_attempts, learning_targets;
DROP INDEX IF EXISTS idx_progress_user_weak;
ALTER TABLE user_progress DROP COLUMN IF EXISTS consecutive_lapses;
ALTER TABLE user_deck_settings DROP COLUMN IF EXISTS daily_review_limit;
