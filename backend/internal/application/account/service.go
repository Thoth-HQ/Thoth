package applicationaccount

import (
	"context"
	"errors"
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
	return s.repo.EnsureSeedAdmin(ctx, email, hash)
}

func (s *Service) Register(ctx context.Context, email, password, displayName string) (AuthResult, error) {
	if !s.allowRegistration {
		return AuthResult{}, domainaccount.ErrRegistrationDisabled
	}
	email = domainaccount.NormalizeEmail(email)
	if err := domainaccount.ValidateEmail(email); err != nil {
		return AuthResult{}, err
	}
	if err := domainaccount.ValidatePassword(password); err != nil {
		return AuthResult{}, err
	}
	hash, err := s.hasher.Hash(ctx, password)
	if err != nil {
		return AuthResult{}, err
	}
	user, err := s.repo.Create(ctx, email, hash, strings.TrimSpace(displayName))
	if err != nil {
		return AuthResult{}, err
	}
	return s.issue(user)
}

func (s *Service) Login(ctx context.Context, email, password string) (AuthResult, error) {
	if len(password) > domainaccount.MaxPasswordBytes {
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	credentials, err := s.repo.FindByEmail(ctx, domainaccount.NormalizeEmail(email))
	if errors.Is(err, domainaccount.ErrNotFound) {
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
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	return s.issue(credentials.User)
}

func (s *Service) issue(user domainaccount.User) (AuthResult, error) {
	token, err := s.tokens.Issue(user)
	if err != nil {
		return AuthResult{}, err
	}
	return AuthResult{Token: token, User: user}, nil
}
