package applicationaccount

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"thoth/backend/internal/domain/account"
)

type Service struct {
	repo              domainaccount.Repository
	hasher            PasswordHasher
	tokens            TokenSigner
	allowRegistration bool
}

func New(repo domainaccount.Repository, hasher PasswordHasher, tokens TokenSigner, allowRegistration bool) *Service {
	return &Service{repo: repo, hasher: hasher, tokens: tokens, allowRegistration: allowRegistration}
}

func (s *Service) AllowRegistration() bool { return s.allowRegistration }

func (s *Service) EnsureSeedAdmin(ctx context.Context, email, password string) error {
	email = domainaccount.NormalizeEmail(email)
	if email == "" {
		slog.DebugContext(ctx, "seed admin ensured", "configured", false)
		return nil
	}
	if err := domainaccount.ValidateEmail(email); err != nil {
		return err
	}
	if err := domainaccount.ValidateSeedPassword(password); err != nil {
		return err
	}
	hash, err := s.hasher.Hash(ctx, password)
	if err != nil {
		return err
	}
	err = s.repo.EnsureSeedAdmin(ctx, email, hash)
	if err == nil {
		slog.DebugContext(ctx, "seed admin ensured", "configured", true)
	}
	return err
}

func (s *Service) Register(ctx context.Context, email, password, displayName string) (AuthResult, error) {
	attempt := func(outcome string) {
		slog.DebugContext(ctx, "register attempt", "allow_registration", s.allowRegistration, "outcome", outcome)
	}
	if !s.allowRegistration {
		attempt("disabled")
		return AuthResult{}, domainaccount.ErrRegistrationDisabled
	}
	email = domainaccount.NormalizeEmail(email)
	if err := domainaccount.ValidateEmail(email); err != nil {
		attempt("invalid_email")
		return AuthResult{}, err
	}
	if err := domainaccount.ValidatePassword(password); err != nil {
		attempt("invalid_password")
		return AuthResult{}, err
	}
	hash, err := s.hasher.Hash(ctx, password)
	if err != nil {
		attempt("hash_failed")
		return AuthResult{}, err
	}
	user, err := s.repo.Create(ctx, email, hash, strings.TrimSpace(displayName))
	if err != nil {
		if errors.Is(err, domainaccount.ErrEmailTaken) {
			attempt("email_taken")
		} else {
			attempt("failed")
		}
		return AuthResult{}, err
	}
	result, err := s.issue(user)
	if err == nil {
		slog.DebugContext(ctx, "register attempt", "allow_registration", s.allowRegistration, "outcome", "ok", "user_id", user.ID)
	} else {
		attempt("issue_failed")
	}
	return result, err
}

func (s *Service) Login(ctx context.Context, email, password string) (AuthResult, error) {
	if len(password) > domainaccount.MaxPasswordBytes {
		slog.DebugContext(ctx, "login attempt", "outcome", "password_too_long")
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	credentials, err := s.repo.FindByEmail(ctx, domainaccount.NormalizeEmail(email))
	if errors.Is(err, domainaccount.ErrNotFound) {
		slog.DebugContext(ctx, "login attempt", "outcome", "not_found")
		s.hasher.CompareDummy(ctx, password)
		if ctx.Err() != nil {
			return AuthResult{}, ctx.Err()
		}
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	if err != nil {
		return AuthResult{}, err
	}
	if err = s.hasher.Compare(ctx, credentials.PasswordHash, password); err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return AuthResult{}, err
		}
		slog.DebugContext(ctx, "login attempt", "outcome", "bad_password")
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	result, err := s.issue(credentials.User)
	if err == nil {
		slog.DebugContext(ctx, "login attempt", "outcome", "ok", "user_id", credentials.User.ID)
	}
	return result, err
}

func (s *Service) issue(user domainaccount.User) (AuthResult, error) {
	token, err := s.tokens.Issue(user)
	if err != nil {
		return AuthResult{}, err
	}
	return AuthResult{Token: token, User: user}, nil
}
