-- name: EnsureSeedAdmin :exec
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, 'Admin', 'admin')
ON CONFLICT (email) DO NOTHING;

-- name: EnsureDemoUser :exec
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, $3, 'user')
ON CONFLICT (email) DO NOTHING;

-- name: CreateUser :one
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, $3, 'user')
RETURNING id, email, display_name, role, created_at;

-- name: FindUserByEmail :one
SELECT id, email, password_hash, display_name, role, created_at
FROM users
WHERE email = $1;

-- name: CreateUserWithRole :one
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, $3, $4)
RETURNING id, email, display_name, role, created_at;

-- name: UpdateUserPasswordByEmail :one
UPDATE users SET password_hash = $2 WHERE email = $1
RETURNING id, email, display_name, role, created_at;

-- name: ListUsersSummary :many
SELECT u.id, u.email, u.display_name, u.role, u.created_at,
       count(p.word_id) FILTER (WHERE p.status IN ('learned', 'mastered'))::bigint AS studied_words
FROM users u LEFT JOIN user_progress p ON p.user_id = u.id
GROUP BY u.id
ORDER BY u.id;

-- name: BumpLearnSessionVersion :exec
UPDATE users SET learn_session_version = learn_session_version + 1 WHERE id = $1;
