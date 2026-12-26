package applicationaccount

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"strings"
	"time"

	"thoth/backend/internal/domain/account"
)

type Service struct {
	repo              domainaccount.Repository
	hasher            PasswordHasher
	tokens            TokenSigner
	allowRegistration bool
	now               func() time.Time

	demoStore DemoStore
	demoEmail string
}

func New(repo domainaccount.Repository, hasher PasswordHasher, tokens TokenSigner, allowRegistration bool) *Service {
	return &Service{
		repo:              repo,
		hasher:            hasher,
		tokens:            tokens,
		allowRegistration: allowRegistration,
		now:               time.Now,
	}
}

func (s *Service) WithDemo(store DemoStore, email string) *Service {
	email = domainaccount.NormalizeEmail(email)
	if store == nil || email == "" {
		return s
	}
	s.demoStore = store
	s.demoEmail = email
	s.allowRegistration = false
	return s
}

func (s *Service) WithClock(now func() time.Time) *Service {
	if now != nil {
		s.now = now
	}
	return s
}

func (s *Service) AllowRegistration() bool { return s.allowRegistration }

func (s *Service) DemoEnabled() bool {
	return s.demoStore != nil
}

func (s *Service) EnsureDemoUser(ctx context.Context) error {
	if !s.DemoEnabled() {
		return nil
	}
	if err := domainaccount.ValidateEmail(s.demoEmail); err != nil {
		return err
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return err
	}
	hash, err := s.hasher.Hash(ctx, hex.EncodeToString(raw[:]))
	if err != nil {
		return err
	}
	user, err := s.demoStore.EnsureDemoUser(ctx, s.demoEmail, hash, "Demo Learner")
	if err != nil {
		return err
	}
	hasProgress, err := s.demoStore.HasDemoProgress(ctx, user.ID)
	if err != nil || hasProgress {
		return err
	}
	_, err = s.demoStore.ResetDemo(ctx, user.ID, s.now().UTC())
	return err
}

func (s *Service) LoginDemo(ctx context.Context) (AuthResult, bool, error) {
	if !s.DemoEnabled() {
		return AuthResult{}, false, domainaccount.ErrDemoDisabled
	}
	user, err := s.demoStore.FindDemoUser(ctx)
	if err != nil {
		return AuthResult{}, false, err
	}
	result, err := s.issue(user)
	return result, false, err
}

func (s *Service) ValidateDemoSession(ctx context.Context, id int64, isDemo bool, version int32) (bool, error) {
	if !s.DemoEnabled() {
		return !isDemo, nil
	}
	current, err := s.demoStore.GetDemoSessionVersion(ctx, id)
	if errors.Is(err, domainaccount.ErrNotFound) {
		return false, nil
	}
	return isDemo && version >= 1 && current == version, err
}

func (s *Service) ScheduledResetDemo(ctx context.Context, now time.Time) error {
	if !s.DemoEnabled() {
		return domainaccount.ErrDemoDisabled
	}
	user, err := s.demoStore.FindDemoUser(ctx)
	if err != nil {
		return err
	}
	_, err = s.demoStore.ResetDemo(ctx, user.ID, now)
	return err
}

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
	if s.DemoEnabled() {
		return AuthResult{}, domainaccount.ErrDemoForbidden
	}
	if len(password) > domainaccount.MaxPasswordBytes {
		slog.DebugContext(ctx, "login attempt", "outcome", "password_too_long")
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	normalized := domainaccount.NormalizeEmail(email)
	credentials, err := s.repo.FindByEmail(ctx, normalized)
	if errors.Is(err, domainaccount.ErrNotFound) || (err == nil && credentials.User.IsDemo) {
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
