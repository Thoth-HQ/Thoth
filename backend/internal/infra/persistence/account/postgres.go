package infraaccount

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/account"
)

type Repository struct {
	queries *sqlcdb.Queries
}

var _ domainaccount.Repository = (*Repository)(nil)

func New(db sqlcdb.DBTX) *Repository {
	return &Repository{queries: sqlcdb.New(db)}
}

func (r *Repository) EnsureSeedAdmin(ctx context.Context, email, passwordHash string) error {
	return r.queries.EnsureSeedAdmin(ctx, sqlcdb.EnsureSeedAdminParams{Email: email, PasswordHash: passwordHash})
}

func (r *Repository) Create(ctx context.Context, email, passwordHash, displayName string) (domainaccount.User, error) {
	row, err := r.queries.CreateUser(ctx, sqlcdb.CreateUserParams{Email: email, PasswordHash: passwordHash, DisplayName: displayName})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return domainaccount.User{}, domainaccount.ErrEmailTaken
		}
		return domainaccount.User{}, err
	}
	return domainaccount.User(row), nil
}

func (r *Repository) FindByEmail(ctx context.Context, email string) (domainaccount.Credentials, error) {
	row, err := r.queries.FindUserByEmail(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) {
		return domainaccount.Credentials{}, domainaccount.ErrNotFound
	}
	if err != nil {
		return domainaccount.Credentials{}, err
	}
	return domainaccount.Credentials{
		User:         domainaccount.User{ID: row.ID, Email: row.Email, DisplayName: row.DisplayName, Role: row.Role, CreatedAt: row.CreatedAt},
		PasswordHash: row.PasswordHash,
	}, nil
}
