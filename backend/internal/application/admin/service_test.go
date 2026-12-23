package applicationadmin_test

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/persistence/admin"
)

type accounts struct {
	user domainaccount.User
	hash string
}

func (*accounts) Hash(_ context.Context, pw string) (string, error) {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(pw))), nil
}

func (a *accounts) CreateWithRole(_ context.Context, email, hash, name, role string) (domainaccount.User, error) {
	a.user = domainaccount.User{ID: 1, Email: email, DisplayName: name, Role: role}
	a.hash = hash
	return a.user, nil
}

func (a *accounts) UpdatePasswordByEmail(_ context.Context, email, hash string) (domainaccount.User, error) {
	if a.user.Email != email {
		return domainaccount.User{}, domainaccount.ErrNotFound
	}
	a.hash = hash
	return a.user, nil
}

func (*accounts) ListSummaries(context.Context) ([]domainaccount.UserSummary, error) { return nil, nil }

func TestAccounts(t *testing.T) {
	a := &accounts{}
	s := applicationadmin.New(a, a, nil, nil)
	ctx := t.Context()
	pw := rand.Text()
	const email = "user@example.invalid"
	for _, tc := range []struct{ email, password, role string }{
		{"bad", pw, "user"}, {email, "short", "admin"}, {email, strings.Repeat("x", 73), "user"}, {email, pw, "owner"},
	} {
		if _, err := s.CreateUser(ctx, tc.email, tc.password, "", tc.role); !errors.Is(err, domainaccount.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
	if a.hash != "" {
		t.Fatal("invalid input reached repository")
	}
	user, err := s.CreateUser(ctx, " User@example.invalid ", pw, " Admin ", "admin")
	if err != nil || user.Email != email || user.DisplayName != "Admin" || user.Role != "admin" || a.hash == pw || a.hash == "" {
		t.Fatal("create", err)
	}
	hash := a.hash
	if _, err := s.ResetPassword(ctx, email, "short"); !errors.Is(err, domainaccount.ErrInvalidInput) || a.hash != hash {
		t.Fatal("invalid reset")
	}
	if updated, err := s.ResetPassword(ctx, strings.ToUpper(email), rand.Text()); err != nil || updated != user || a.hash == hash {
		t.Fatal("reset", err)
	}
	if users, err := s.ListUsers(ctx); err != nil || users == nil || len(users) != 0 {
		t.Fatal(users, err)
	}
}

type store struct{ countErr error }

func (store) PublicDecks(context.Context) ([]applicationadmin.PublicDeck, error) {
	return []applicationadmin.PublicDeck{{ID: 1, Slug: "test", ContentVersion: 2, WordCount: 3}}, nil
}

func (store) PackIdentity(context.Context) (string, error) { return "abc", nil }

func (s store) DatabaseCounts(context.Context) (applicationadmin.Counts, error) {
	return applicationadmin.Counts{Words: 10}, s.countErr
}

func (store) MigrationStatus(context.Context) (applicationadmin.Migrations, error) {
	return applicationadmin.Migrations{Applied: []string{"001"}, Pending: []string{"002"}}, nil
}

func TestDBStatus(t *testing.T) {
	for _, e := range []error{nil, applicationadmin.ErrIncompleteSchema} {
		s := applicationadmin.New(nil, nil, store{e}, nil)
		status, err := s.DBStatus(t.Context())
		if err != nil || len(status.Applied) != 1 || len(status.Pending) != 1 || (status.Counts == nil) != (e != nil) || status.Counts != nil && status.Counts.Words != 10 {
			t.Fatal(status, err)
		}
	}
}

func TestVerifyPacks(t *testing.T) {
	s := applicationadmin.New(nil, nil, store{}, &infraadmin.Repository{})
	entry := fmt.Sprintf(`{"deck_id":1,"slug":"test","content_version":2,"word_count":3,"bytes":2,"sha256":"%x","path":"test.v2.json"}`, sha256.Sum256([]byte("{}")))
	manifest := func(entries string) string { return `{"pack_identity":"abc","packs":[` + entries + `]}` }
	good := manifest(entry)
	for name, tc := range map[string]struct{ manifest, data, issue string }{
		"valid":     {good, "{}", ""},
		"invalid":   {good + "!", "{}", "invalid manifest"},
		"identity":  {strings.Replace(good, "abc", "def", 1), "{}", "pack_identity"},
		"missing":   {manifest(""), "{}", "missing deck"},
		"duplicate": {manifest(entry + "," + entry), "{}", "duplicate"},
		"extra":     {manifest(entry + `,{"deck_id":2}`), "{}", "unexpected deck"},
		"version":   {strings.Replace(good, `"content_version":2`, `"content_version":1`, 1), "{}", "stale"},
		"words":     {strings.Replace(good, `"word_count":3`, `"word_count":2`, 1), "{}", "stale"},
		"path":      {strings.Replace(good, "test.v2.json", "../test.v2.json", 1), "{}", "stale"},
		"tamper":    {good, "[]", "sha256"},
		"size":      {good, "[1]", "size"},
		"absent":    {good, "", "missing"},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			write := func(name, value string) {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
			}
			write("manifest.json", tc.manifest)
			if tc.data != "" {
				write("test.v2.json", tc.data)
			}
			report, err := s.VerifyPacks(t.Context(), dir)
			if err != nil || report.TotalDecks != 1 || report.OK != (tc.issue == "") || !strings.Contains(strings.Join(report.Issues, " "), tc.issue) {
				t.Fatal(report, err)
			}
		})
	}
}

func (store) SeedStarter(_ context.Context, onlyIfEmpty bool) (applicationadmin.StarterSeedResult, error) {
	return applicationadmin.StarterSeedResult{Skipped: onlyIfEmpty, DeckID: 42}, nil
}

func TestSeedStarter(t *testing.T) {
	result, err := applicationadmin.New(nil, nil, store{}, nil).SeedStarter(t.Context())
	if err != nil || result.Skipped || result.DeckID != 42 {
		t.Fatal(result, err)
	}
}
