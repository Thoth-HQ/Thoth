package interfacescli

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"regexp"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/domain/account"
)

type backend struct {
	pw     string
	dir    string
	issues []string
}

func (b *backend) Hash(_ context.Context, pw string) (string, error) {
	b.pw = pw
	return "hash-only", nil
}

func (b *backend) CreateWithRole(_ context.Context, email, hash, name, role string) (domainaccount.User, error) {
	if hash != "hash-only" {
		return domainaccount.User{}, domainaccount.ErrInvalidInput
	}
	return domainaccount.User{ID: 42, Email: email, DisplayName: name, Role: role}, nil
}

func (*backend) UpdatePasswordByEmail(_ context.Context, email, hash string) (domainaccount.User, error) {
	if email != "test@example.com" {
		return domainaccount.User{}, domainaccount.ErrNotFound
	}
	return domainaccount.User{ID: 42, Email: email, Role: "user"}, nil
}

func (*backend) ListSummaries(context.Context) ([]domainaccount.UserSummary, error) {
	return []domainaccount.UserSummary{{ID: 42, Email: "test@example.com", Role: "user", StudiedWords: 11}}, nil
}

func (*backend) PublicDecks(context.Context) ([]applicationadmin.PublicDeck, error) { return nil, nil }

func (*backend) PackIdentity(context.Context) (string, error) { return "identity", nil }

func (*backend) DatabaseCounts(context.Context) (applicationadmin.Counts, error) {
	return applicationadmin.Counts{PublicDecks: 6}, nil
}

func (*backend) MigrationStatus(context.Context) (applicationadmin.Migrations, error) {
	return applicationadmin.Migrations{Pending: []string{"002.sql"}}, nil
}

func (b *backend) Verify(_ context.Context, dir, _ string, _ []applicationadmin.PublicDeck) ([]string, error) {
	b.dir = dir
	return b.issues, nil
}

func (b *backend) run(t *testing.T, cmd, input string, want int) string {
	t.Helper()
	var out, stderr bytes.Buffer
	svc := applicationadmin.New(b, b, b, b)
	code := RunAdmin(t.Context(), strings.Fields(cmd), strings.NewReader(input), &out, &stderr, svc, "default")
	if code != want || code == 0 && stderr.Len() != 0 || code != 0 && stderr.Len() == 0 {
		t.Fatalf("exit %d, want %d", code, want)
	}
	if b.pw != "" && strings.Contains(stderr.String(), b.pw) || strings.Contains(out.String()+stderr.String(), "hash-only") || strings.Contains(out.String(), "password_hash") {
		t.Fatal("credential leak")
	}
	return out.String()
}

func TestHelpAndUsage(t *testing.T) {
	b := &backend{}
	for _, prefix := range []string{"", "user ", "packs ", "db "} {
		for _, flag := range []string{"--help", "-h"} {
			if AdminNeedsDatabase(strings.Fields(prefix+flag)) || !strings.Contains(b.run(t, prefix+flag, "", 0), "Usage") {
				t.Fatal("help")
			}
		}
	}
	b.pw = rand.Text()
	for _, cmd := range []string{"", "other", "user", "db delete", "user list trailing", "user create", "user create --email test@example.com --role owner",
		"user create --email test@example.com --password " + b.pw, "user reset-password --email test@example.com --password=" + b.pw,
		"user create --email test@example.com --password-stdin --generate-password"} {
		if AdminNeedsDatabase(strings.Fields(cmd)) || b.run(t, cmd, "", 2) != "" {
			t.Fatal("invalid usage")
		}
	}
}

func TestUserCommands(t *testing.T) {
	b := &backend{}
	for _, cmd := range []string{"user create --role admin --name Admin", "user reset-password --generate-password"} {
		out := b.run(t, cmd+" --email test@example.com --json", "", 0)
		var result struct {
			ID       int64  `json:"id"`
			Password string `json:"generated_password"`
		}
		if json.Unmarshal([]byte(out), &result) != nil || result.ID != 42 || result.Password != b.pw || !regexp.MustCompile(`^[a-zA-Z0-9_-]{20}$`).MatchString(b.pw) {
			t.Fatal("generated credentials")
		}
	}
	input := "  " + rand.Text() + " "
	for _, cmd := range []string{"user create", "user reset-password"} {
		args := cmd + " --email test@example.com --password-stdin --json"
		out := b.run(t, args, input+"\r\n", 0)
		if b.pw != input || strings.Contains(out, input) || strings.Contains(out, "password") {
			t.Fatal("stdin handling")
		}
		b.run(t, args, "short\n", 2)
		b.run(t, args, strings.Repeat("x", 73), 2)
	}
	if b.run(t, "user reset-password --email missing@example.com", "", 1) != "" {
		t.Fatal("password printed on failure")
	}
	if !strings.Contains(b.run(t, "user list", "", 0), "test@example.com") {
		t.Fatal("table")
	}
	if out := b.run(t, "user list --json", "", 0); !strings.HasPrefix(out, "[") || !strings.Contains(out, `"studied_words":11`) {
		t.Fatal("list")
	}
}

func TestDiagnostics(t *testing.T) {
	b := &backend{}
	if !strings.Contains(b.run(t, "packs verify", "", 0), "true") || b.dir != "default" {
		t.Fatal("default directory")
	}
	b.issues = []string{"mismatch"}
	if !strings.Contains(b.run(t, "packs verify --packs-dir other --json", "", 1), `"ok":false`) || b.dir != "other" {
		t.Fatal("mismatch")
	}
	if !strings.Contains(b.run(t, "db status", "", 0), "002.sql") || !strings.Contains(b.run(t, "db status --json", "", 0), `"public_decks":6`) {
		t.Fatal("status")
	}
}

func (*backend) SeedStarter(_ context.Context, onlyIfEmpty bool) (applicationadmin.StarterSeedResult, error) {
	return applicationadmin.StarterSeedResult{Slug: "dutch-essentials", DeckID: 7, Skipped: onlyIfEmpty, WordsInserted: 99, DeckWordsLinked: 100, DictEntries: 160, DictForms: 300, CorpusSentences: 50}, nil
}

func TestSeedStarter(t *testing.T) {
	b := &backend{}
	if !AdminNeedsDatabase([]string{"db", "seed-starter"}) {
		t.Fatal("missing database requirement")
	}
	b.run(t, "db seed-starter --unknown", "", 2)
	out := b.run(t, "db seed-starter", "", 0)
	if !strings.Contains(out, "dutch-essentials") || !strings.Contains(out, "99 words inserted") {
		t.Fatal(out)
	}
	out = b.run(t, "db seed-starter --json", "", 0)
	if strings.TrimSpace(out) != `{"deck_id":7,"slug":"dutch-essentials","skipped":false,"words_inserted":99,"deck_words_linked":100,"dict_entries":160,"dict_forms":300,"corpus_sentences":50}` {
		t.Fatal(out)
	}
}

type demoBackend struct {
	count   int64
	missing bool
	calls   int
}

func (b *demoBackend) CountNonDemoUsers(context.Context) (int64, error) { return b.count, nil }

func (b *demoBackend) FindDemoUser(context.Context) (domainaccount.User, error) {
	if b.missing {
		return domainaccount.User{}, domainaccount.ErrNotFound
	}
	return domainaccount.User{ID: 5, IsDemo: true}, nil
}

func (b *demoBackend) ResetDemo(context.Context, int64, time.Time) (int32, error) {
	b.calls++
	return 7, nil
}

func TestAdminDemoReset(t *testing.T) {
	for _, tc := range []struct {
		store *demoBackend
		flags string
		code  int
		want  string
	}{
		{nil, "", 1, "Demo mode is disabled"},
		{&demoBackend{count: 1}, "", 1, "Demo reset refused: non-demo users exist"},
		{&demoBackend{missing: true}, "", 1, "Demo user not found"},
		{&demoBackend{}, "", 0, "Demo user 5 reset (session version 7)"},
		{&demoBackend{}, " --json", 0, `{"reset":true,"session_version":7,"user_id":5}`},
	} {
		svc := applicationadmin.New(nil, nil, nil, nil)
		if tc.store != nil {
			svc.WithDemo(tc.store)
		}
		args := strings.Fields("demo reset" + tc.flags)
		var buf bytes.Buffer
		if !AdminNeedsDatabase(args) || RunAdmin(t.Context(), args, nil, &buf, &buf, svc, "") != tc.code || strings.TrimSpace(buf.String()) != tc.want {
			t.Fatal(buf.String())
		}
		if tc.store != nil && tc.store.calls != 1-tc.code {
			t.Fatal(tc.store.calls)
		}
	}
}
