package domainaccount

import "errors"

var (
	ErrDemoIsolation        = errors.New("non-demo users exist")
	ErrInvalidCredentials   = errors.New("invalid credentials")
	ErrRegistrationDisabled = errors.New("registration disabled")
	ErrEmailTaken           = errors.New("email taken")
	ErrInvalidInput         = errors.New("invalid input")
	ErrUnauthorized         = errors.New("unauthorized")
	ErrNotFound             = errors.New("user not found")
	ErrDemoDisabled         = errors.New("demo disabled")
	ErrDemoForbidden        = errors.New("unavailable in demo mode")
)
