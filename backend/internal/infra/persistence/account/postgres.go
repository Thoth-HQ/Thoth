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
var _ domainaccount.AdminRepository = (*Repository)(nil)

func New(db sqlcdb.DBTX) *Repository {
	return &Repository{queries: sqlcdb.New(db)}
}

func (r *Repository) EnsureSeedAdmin(ctx context.Context, email, passwordHash string) error {
	return r.queries.EnsureSeedAdmin(ctx, sqlcdb.EnsureSeedAdminParams{Email: email, PasswordHash: passwordHash})
}

func (r *Repository) Create(ctx context.Context, email, passwordHash, displayName string) (domainaccount.User, error) {
	row, err := r.queries.CreateUser(ctx, sqlcdb.CreateUserParams{Email: email, PasswordHash: passwordHash, DisplayName: displayName})
	return domainaccount.User{ID: row.ID, Email: row.Email, DisplayName: row.DisplayName, Role: row.Role, CreatedAt: row.CreatedAt}, accountError(err)
}

func accountError(err error) error {
	var pgErr *pgconn.PgError
	switch {
	case errors.As(err, &pgErr) && pgErr.Code == "23505":
		return domainaccount.ErrEmailTaken
	case errors.Is(err, pgx.ErrNoRows):
		return domainaccount.ErrNotFound
	default:
		return err
	}
}

func (r *Repository) FindByEmail(ctx context.Context, email string) (domainaccount.Credentials, error) {
	row, err := r.queries.FindUserByEmail(ctx, email)
	if err != nil {
		return domainaccount.Credentials{}, accountError(err)
	}
	return domainaccount.Credentials{
		User:         domainaccount.User{ID: row.ID, Email: row.Email, DisplayName: row.DisplayName, Role: row.Role, CreatedAt: row.CreatedAt, IsDemo: row.IsDemo, DemoSessionVersion: row.DemoSessionVersion},
		PasswordHash: row.PasswordHash,
	}, nil
}

func (r *Repository) CreateWithRole(ctx context.Context, email, passwordHash, displayName, role string) (domainaccount.User, error) {
	row, err := r.queries.CreateUserWithRole(ctx, sqlcdb.CreateUserWithRoleParams{Email: email, PasswordHash: passwordHash, DisplayName: displayName, Role: role})
	return domainaccount.User{ID: row.ID, Email: row.Email, DisplayName: row.DisplayName, Role: row.Role, CreatedAt: row.CreatedAt}, accountError(err)
}

func (r *Repository) UpdatePasswordByEmail(ctx context.Context, email, passwordHash string) (domainaccount.User, error) {
	row, err := r.queries.UpdateUserPasswordByEmail(ctx, sqlcdb.UpdateUserPasswordByEmailParams{Email: email, PasswordHash: passwordHash})
	return domainaccount.User{ID: row.ID, Email: row.Email, DisplayName: row.DisplayName, Role: row.Role, CreatedAt: row.CreatedAt}, accountError(err)
}

func (r *Repository) ListSummaries(ctx context.Context) ([]domainaccount.UserSummary, error) {
	rows, err := r.queries.ListUsersSummary(ctx)
	if err != nil {
		return nil, err
	}
	users := make([]domainaccount.UserSummary, len(rows))
	for i, row := range rows {
		users[i] = domainaccount.UserSummary(row)
	}
	return users, nil
}
