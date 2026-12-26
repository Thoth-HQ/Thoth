package domainaccount

import (
	"context"
	"time"
)

type DemoResetter interface {
	CountNonDemoUsers(context.Context) (int64, error)
	FindDemoUser(context.Context) (User, error)
	ResetDemo(ctx context.Context, userID int64, now time.Time) (int32, error)
}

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
