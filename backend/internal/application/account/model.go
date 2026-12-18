package applicationaccount

import (
	"context"

	"thoth/backend/internal/domain/account"
)

type AuthResult struct {
	Token string
	User  domainaccount.User
}

type PasswordHasher interface {
	Hash(ctx context.Context, password string) (string, error)
	Compare(ctx context.Context, hash, password string) error
	CompareDummy(ctx context.Context, password string)
}

type TokenSigner interface {
	Issue(user domainaccount.User) (string, error)
}
