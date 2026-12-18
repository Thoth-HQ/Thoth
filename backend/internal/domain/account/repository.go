package domainaccount

import "context"

type Repository interface {
	EnsureSeedAdmin(ctx context.Context, email, passwordHash string) error
	Create(ctx context.Context, email, passwordHash, displayName string) (User, error)
	FindByEmail(ctx context.Context, email string) (Credentials, error)
}

type AdminRepository interface {
	CreateWithRole(ctx context.Context, email, passwordHash, displayName, role string) (User, error)
	UpdatePasswordByEmail(ctx context.Context, email, passwordHash string) (User, error)
	ListSummaries(ctx context.Context) ([]UserSummary, error)
}
