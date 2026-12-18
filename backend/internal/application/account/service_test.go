package applicationaccount

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"testing"

	"thoth/backend/internal/domain/account"
)

type repository struct {
	account domainaccount.Credentials
	findErr error
}

func (r *repository) EnsureSeedAdmin(_ context.Context, email, hash string) error {
	r.account = domainaccount.Credentials{User: domainaccount.User{ID: 1, Email: email, Role: domainaccount.RoleAdmin, DisplayName: "Admin"}, PasswordHash: hash}
	return nil
}

func (r *repository) Create(_ context.Context, email, hash, name string) (domainaccount.User, error) {
	if r.account.User.Email == email {
		return domainaccount.User{}, domainaccount.ErrEmailTaken
	}
	user := domainaccount.User{ID: 2, Email: email, Role: domainaccount.RoleUser, DisplayName: name}
	r.account = domainaccount.Credentials{User: user, PasswordHash: hash}
	return user, nil
}

func (r *repository) FindByEmail(_ context.Context, email string) (domainaccount.Credentials, error) {
	if r.findErr != nil {
		return domainaccount.Credentials{}, r.findErr
	}
	if r.account.User.Email != email {
		return domainaccount.Credentials{}, domainaccount.ErrNotFound
	}
	return r.account, nil
}

type hasher struct {
	dummyPassword string
	hashErr       error
	compareErr    error
}

func (h *hasher) Hash(_ context.Context, password string) (string, error) {
	return "hash:" + password, h.hashErr
}

func (h *hasher) Compare(_ context.Context, hash, password string) error {
	if h.compareErr != nil {
		return h.compareErr
	}
	if hash != "hash:"+password {
		return errors.New("mismatch")
	}
	return nil
}

func (h *hasher) CompareDummy(_ context.Context, password string) { h.dummyPassword = password }

type signer struct {
	user domainaccount.User
	err  error
}

func (s *signer) Issue(user domainaccount.User) (string, error) {
	s.user = user
	return "signed", s.err
}

func TestAccountValidation(t *testing.T) {
	ctx := t.Context()
	s := New(nil, nil, nil, false)
	if s.AllowRegistration() {
		t.Fatal("registration enabled")
	}
	if _, err := s.Register(ctx, "", "", ""); err != domainaccount.ErrRegistrationDisabled {
		t.Fatal("registration gate", err)
	}
	if err := s.EnsureSeedAdmin(ctx, "  ", ""); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureSeedAdmin(ctx, "seed@example.com", "changeme"); err != domainaccount.ErrInvalidInput {
		t.Fatal("accepted seed placeholder")
	}
	if _, err := s.Login(ctx, "seed@example.com", strings.Repeat("a", 73)); err != domainaccount.ErrInvalidCredentials {
		t.Fatal("overlong login", err)
	}
	s = New(nil, nil, nil, true)
	if !s.AllowRegistration() {
		t.Fatal("registration disabled")
	}
	for _, tc := range []struct{ email, password string }{
		{"", rand.Text()},
		{"bad", rand.Text()},
		{"a@localhost", rand.Text()},
		{"a b@example.com", rand.Text()},
		{"Name <a@example.com>", rand.Text()},
		{"a@example.com", strings.Repeat("界", 7)},
		{"a@example.com", strings.Repeat("界", 25)},
		{"a@example.com", strings.Repeat("a", 73)},
	} {
		if _, err := s.Register(ctx, tc.email, tc.password, ""); err != domainaccount.ErrInvalidInput {
			t.Error("registration validation", err)
		}
		if tc.email != "" && s.EnsureSeedAdmin(ctx, tc.email, tc.password) != domainaccount.ErrInvalidInput {
			t.Error("seed validation")
		}
	}
}

func TestSeedAndRegister(t *testing.T) {
	ctx := t.Context()
	for _, seed := range []bool{true, false} {
		repo, h, tokens := &repository{}, &hasher{}, &signer{}
		s := New(repo, h, tokens, !seed)
		const email = " Learner@EXAMPLE.Com "
		password := strings.Repeat(rand.Text(), 3)[:72]
		if seed {
			if err := s.EnsureSeedAdmin(ctx, email, password); err != nil {
				t.Fatal(err)
			}
			if repo.account.User.Role != domainaccount.RoleAdmin || tokens.user.ID != 0 {
				t.Fatal("unexpected seed result")
			}
		} else {
			result, err := s.Register(ctx, email, password, " Learner ")
			if err != nil || result.User.DisplayName != "Learner" || result.User.Role != domainaccount.RoleUser || result.User != tokens.user || result.Token != "signed" {
				t.Fatal("incorrect registration", err)
			}
			if _, err := s.Register(ctx, "learner@example.com", rand.Text(), ""); err != domainaccount.ErrEmailTaken {
				t.Fatal("duplicate registration", err)
			}
		}
		result, err := s.Login(ctx, email, password)
		if err != nil || result.User.Email != "learner@example.com" || result.User != repo.account.User || tokens.user != result.User || result.Token != "signed" {
			t.Fatal("incorrect login", err)
		}
		if _, err := s.Login(ctx, email, rand.Text()); err != domainaccount.ErrInvalidCredentials || h.dummyPassword != "" {
			t.Fatal("wrong password handling", err)
		}
		if _, err := s.Login(ctx, "missing@example.com", password); err != domainaccount.ErrInvalidCredentials || h.dummyPassword != password {
			t.Fatal("unknown email handling", err)
		}
	}
}

func TestAccountErrors(t *testing.T) {
	ctx := t.Context()
	const email = "learner@example.com"
	password := rand.Text()
	failure := errors.New("unavailable")
	repo, h, tokens := &repository{findErr: failure}, &hasher{hashErr: failure}, &signer{err: failure}
	s := New(repo, h, tokens, true)
	if _, err := s.Login(ctx, email, password); err != failure || h.dummyPassword != "" {
		t.Error("lookup failure", err)
	}
	if err := s.EnsureSeedAdmin(ctx, email, password); err != failure {
		t.Error("seed hash failure", err)
	}
	if _, err := s.Register(ctx, email, password, ""); err != failure {
		t.Error("registration hash failure", err)
	}
	h.hashErr = nil
	if result, err := s.Register(ctx, email, password, ""); err != failure || result != (AuthResult{}) {
		t.Error("signer failure", err)
	}
	repo.findErr = nil
	repo.account = domainaccount.Credentials{User: domainaccount.User{ID: 1, Email: email, Role: domainaccount.RoleUser}, PasswordHash: "hash:" + password}
	for _, ctxErr := range []error{context.Canceled, context.DeadlineExceeded} {
		h.compareErr = ctxErr
		if _, err := s.Login(ctx, email, password); !errors.Is(err, ctxErr) {
			t.Errorf("expected %v on compare error, got %v", ctxErr, err)
		}
	}
	h.compareErr = nil
	canceled, stop := context.WithCancel(ctx)
	stop()
	if _, err := s.Login(canceled, "missing@example.com", password); !errors.Is(err, context.Canceled) {
		t.Errorf("expected context.Canceled on dummy compare, got %v", err)
	}
}
