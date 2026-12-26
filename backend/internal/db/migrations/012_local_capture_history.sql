-- Back up the database and legacy photos before upgrading. Keep daily Vision usage.
DROP TABLE IF EXISTS capture_commit_operations;
DROP TABLE IF EXISTS capture_words;
DROP TABLE IF EXISTS capture_pending_deletes;
DROP TABLE IF EXISTS user_captures;
