-- name: EnsureSeedAdmin :exec
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, 'Admin', 'admin')
ON CONFLICT (email) DO NOTHING;

-- name: InsertDemoUser :exec
INSERT INTO users (email, password_hash, display_name, role, is_demo)
VALUES ($1, $2, $3, 'user', TRUE);

-- name: UpdateDemoEmail :exec
UPDATE users SET email = $1 WHERE is_demo = TRUE AND email <> $1;

-- name: FindDemoUser :one
SELECT id, email, display_name, role, created_at, is_demo, demo_session_version
FROM users WHERE is_demo = TRUE;

-- name: CountNonDemoUsers :one
SELECT count(*) FROM users WHERE is_demo = FALSE;

-- name: GetDemoSessionVersion :one
SELECT demo_session_version FROM users WHERE id = $1 AND is_demo = TRUE;

-- name: BumpDemoSessionAndLearnVersion :one
UPDATE users SET learn_session_version = learn_session_version + 1,
                 demo_session_version = demo_session_version + 1
WHERE id = $1 AND is_demo = TRUE RETURNING demo_session_version;

-- name: CreateUser :one
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, $3, 'user')
RETURNING id, email, display_name, role, created_at;

-- name: FindUserByEmail :one
SELECT id, email, password_hash, display_name, role, created_at, is_demo, demo_session_version
FROM users
WHERE email = $1;

-- name: CreateUserWithRole :one
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, $3, $4)
RETURNING id, email, display_name, role, created_at;

-- name: UpdateUserPasswordByEmail :one
UPDATE users SET password_hash = $2 WHERE email = $1 AND is_demo = FALSE
RETURNING id, email, display_name, role, created_at;

-- name: ListUsersSummary :many
SELECT u.id, u.email, u.display_name, u.role, u.created_at,
       count(p.word_id) FILTER (WHERE p.status IN ('learned', 'mastered'))::bigint AS studied_words
FROM users u LEFT JOIN user_progress p ON p.user_id = u.id
GROUP BY u.id
ORDER BY u.id;

-- name: BumpLearnSessionVersion :exec
UPDATE users SET learn_session_version = learn_session_version + 1 WHERE id = $1;
