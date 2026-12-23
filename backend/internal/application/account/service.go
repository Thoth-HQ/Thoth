package applicationaccount

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"

	"thoth/backend/internal/domain/account"
)

const defaultDemoIdle = 15 * time.Minute

type Service struct {
	repo              domainaccount.Repository
	hasher            PasswordHasher
	tokens            TokenSigner
	allowRegistration bool
	now               func() time.Time

	demoStore      DemoStore
	demoEmail      string
	demoIdle       time.Duration
	demoMu         sync.Mutex
	demoUser       domainaccount.User
	demoLastActive time.Time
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

func (s *Service) WithDemo(store DemoStore, email string, idle time.Duration) *Service {
	email = domainaccount.NormalizeEmail(email)
	if store == nil || email == "" {
		return s
	}
	if idle <= 0 {
		idle = defaultDemoIdle
	}
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	s.demoStore = store
	s.demoEmail = email
	s.demoIdle = idle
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
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	return s.demoStore != nil && s.demoEmail != ""
}

func (s *Service) DemoUserID() int64 {
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	return s.demoUser.ID
}

func (s *Service) IsDemoUser(userID int64) bool {
	if userID <= 0 {
		return false
	}
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	return s.demoUser.ID != 0 && s.demoUser.ID == userID
}

func (s *Service) TouchDemoActivity(userID int64) {
	if userID <= 0 {
		return
	}
	s.demoMu.Lock()
	if s.demoUser.ID != 0 && s.demoUser.ID == userID {
		s.demoLastActive = s.now().UTC()
	}
	s.demoMu.Unlock()
}

func (s *Service) ensureDemoLocked(ctx context.Context) error {
	if s.demoStore == nil || s.demoEmail == "" {
		return domainaccount.ErrDemoDisabled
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
	user.IsDemo = true
	lastActive, hasProgress, err := s.demoStore.DemoState(ctx, user.ID)
	if err != nil {
		return err
	}
	now := s.now().UTC()
	if !hasProgress {
		if err := s.demoStore.ResetDemo(ctx, user.ID, now); err != nil {
			return err
		}
		lastActive = now
	}
	s.demoUser = user
	s.demoLastActive = lastActive
	slog.DebugContext(ctx, "demo user ensured", "user_id", user.ID, "seeded", !hasProgress)
	return nil
}

func (s *Service) EnsureDemoUser(ctx context.Context) error {
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	if s.demoStore == nil || s.demoEmail == "" {
		return nil
	}
	return s.ensureDemoLocked(ctx)
}

func (s *Service) LoginDemo(ctx context.Context) (AuthResult, bool, error) {
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	if s.demoStore == nil || s.demoEmail == "" {
		return AuthResult{}, false, domainaccount.ErrDemoDisabled
	}
	if s.demoUser.ID == 0 {
		if err := s.ensureDemoLocked(ctx); err != nil {
			return AuthResult{}, false, err
		}
	}
	_, hasProgress, err := s.demoStore.DemoState(ctx, s.demoUser.ID)
	if err != nil {
		return AuthResult{}, false, err
	}
	now := s.now().UTC()
	reset := false
	if !hasProgress || now.Sub(s.demoLastActive) >= s.demoIdle {
		if err := s.demoStore.ResetDemo(ctx, s.demoUser.ID, now); err != nil {
			return AuthResult{}, false, err
		}
		reset = true
	}
	s.demoLastActive = now
	user := s.demoUser
	user.IsDemo = true
	result, err := s.issue(user)
	if err == nil {
		slog.DebugContext(ctx, "demo login", "user_id", user.ID, "reset", reset)
	}
	return result, reset, err
}

func (s *Service) ResetDemo(ctx context.Context, userID int64) error {
	s.demoMu.Lock()
	defer s.demoMu.Unlock()
	if s.demoStore == nil || s.demoUser.ID == 0 || userID != s.demoUser.ID {
		return domainaccount.ErrDemoForbidden
	}
	now := s.now().UTC()
	if err := s.demoStore.ResetDemo(ctx, userID, now); err != nil {
		return err
	}
	s.demoLastActive = now
	slog.DebugContext(ctx, "demo reset", "user_id", userID)
	return nil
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
	if len(password) > domainaccount.MaxPasswordBytes {
		slog.DebugContext(ctx, "login attempt", "outcome", "password_too_long")
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	normalized := domainaccount.NormalizeEmail(email)
	s.demoMu.Lock()
	demoEmail := s.demoEmail
	s.demoMu.Unlock()
	if demoEmail != "" && normalized == demoEmail {
		s.hasher.CompareDummy(ctx, password)
		if ctx.Err() != nil {
			return AuthResult{}, ctx.Err()
		}
		return AuthResult{}, domainaccount.ErrInvalidCredentials
	}
	credentials, err := s.repo.FindByEmail(ctx, normalized)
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
