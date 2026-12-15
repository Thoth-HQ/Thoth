-- name: EnsureSeedAdmin :exec
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, 'Admin', 'admin')
ON CONFLICT (email) DO NOTHING;

-- name: CreateUser :one
INSERT INTO users (email, password_hash, display_name, role)
VALUES ($1, $2, $3, 'user')
RETURNING id, email, display_name, role, created_at;

-- name: FindUserByEmail :one
SELECT id, email, password_hash, display_name, role, created_at
FROM users
WHERE email = $1;
