package applicationaccount

import "thoth/backend/internal/domain/account"

type AuthResult struct {
	Token string
	User  domainaccount.User
}

type PasswordHasher interface {
	Hash(password string) (string, error)
	Compare(hash, password string) error
	CompareDummy(password string)
}

type TokenSigner interface {
	Issue(user domainaccount.User) (string, error)
}
