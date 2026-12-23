package applicationaccount

import (
	"context"
	"time"

	"thoth/backend/internal/domain/account"
)

type AuthResult struct {
	Token string
	User  domainaccount.User
}

type DemoStore interface {
	EnsureDemoUser(ctx context.Context, email, passwordHash, displayName string) (domainaccount.User, error)
	DemoState(ctx context.Context, userID int64) (lastActivity time.Time, hasProgress bool, err error)
	ResetDemo(ctx context.Context, userID int64, now time.Time) error
}

type PasswordHasher interface {
	Hash(ctx context.Context, password string) (string, error)
	Compare(ctx context.Context, hash, password string) error
	CompareDummy(ctx context.Context, password string)
}

type TokenSigner interface {
	Issue(user domainaccount.User) (string, error)
}
