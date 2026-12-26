package applicationadmin

import (
	"context"
	"errors"
	"strings"
	"time"

	"thoth/backend/internal/domain/account"
)

type PublicDeck struct {
	ID             int64
	Slug           string
	ContentVersion int32
	WordCount      int64
}

type Counts struct {
	Users, PublicDecks, PrivateDecks, Words int64
	DictEntries, CorpusSentences            int64
}

type Migrations struct{ Applied, Pending []string }

type Status struct {
	Migrations
	Counts *Counts
}

type PackReport struct {
	OK         bool
	TotalDecks int
	Issues     []string
}

type StarterSeedResult struct {
	DeckID          int64  `json:"deck_id"`
	Slug            string `json:"slug"`
	Skipped         bool   `json:"skipped"`
	WordsInserted   int64  `json:"words_inserted"`
	DeckWordsLinked int64  `json:"deck_words_linked"`
	DictEntries     int64  `json:"dict_entries"`
	DictForms       int64  `json:"dict_forms"`
	CorpusSentences int64  `json:"corpus_sentences"`
}

type Store interface {
	SeedStarter(ctx context.Context, onlyIfEmpty bool) (StarterSeedResult, error)
	PublicDecks(context.Context) ([]PublicDeck, error)
	PackIdentity(context.Context) (string, error)
	DatabaseCounts(context.Context) (Counts, error)
	MigrationStatus(context.Context) (Migrations, error)
}

type PackVerifier interface {
	Verify(ctx context.Context, dir, identity string, decks []PublicDeck) ([]string, error)
}

type PasswordHasher interface {
	Hash(context.Context, string) (string, error)
}

type Service struct {
	demo     domainaccount.DemoResetter
	users    domainaccount.AdminRepository
	hasher   PasswordHasher
	store    Store
	verifier PackVerifier
}

func New(users domainaccount.AdminRepository, hasher PasswordHasher, store Store, verifier PackVerifier) *Service {
	return &Service{users: users, hasher: hasher, store: store, verifier: verifier}
}

func (s *Service) WithDemo(store domainaccount.DemoResetter) *Service {
	s.demo = store
	return s
}

func (s *Service) DemoReset(ctx context.Context) (int64, int32, error) {
	if s.demo == nil {
		return 0, 0, domainaccount.ErrDemoDisabled
	}
	count, err := s.demo.CountNonDemoUsers(ctx)
	if err != nil {
		return 0, 0, err
	}
	if count != 0 {
		return 0, 0, domainaccount.ErrDemoIsolation
	}
	user, err := s.demo.FindDemoUser(ctx)
	if err != nil {
		return 0, 0, err
	}
	if !user.IsDemo {
		return 0, 0, domainaccount.ErrNotFound
	}
	version, err := s.demo.ResetDemo(ctx, user.ID, time.Now().UTC())
	return user.ID, version, err
}

func (s *Service) hash(ctx context.Context, email, password string) (string, error) {
	if err := domainaccount.ValidateEmail(email); err != nil {
		return "", err
	}
	if err := domainaccount.ValidatePassword(password); err != nil {
		return "", err
	}
	return s.hasher.Hash(ctx, password)
}

func (s *Service) CreateUser(ctx context.Context, email, password, name, role string) (domainaccount.User, error) {
	if s.demo != nil {
		return domainaccount.User{}, domainaccount.ErrDemoForbidden
	}
	if err := domainaccount.ValidateRole(role); err != nil {
		return domainaccount.User{}, err
	}
	email = domainaccount.NormalizeEmail(email)
	hash, err := s.hash(ctx, email, password)
	if err != nil {
		return domainaccount.User{}, err
	}
	return s.users.CreateWithRole(ctx, email, hash, strings.TrimSpace(name), role)
}

func (s *Service) ResetPassword(ctx context.Context, email, password string) (domainaccount.User, error) {
	email = domainaccount.NormalizeEmail(email)
	hash, err := s.hash(ctx, email, password)
	if err != nil {
		return domainaccount.User{}, err
	}
	return s.users.UpdatePasswordByEmail(ctx, email, hash)
}

func (s *Service) ListUsers(ctx context.Context) ([]domainaccount.UserSummary, error) {
	users, err := s.users.ListSummaries(ctx)
	if users == nil && err == nil {
		users = []domainaccount.UserSummary{}
	}
	return users, err
}

func (s *Service) VerifyPacks(ctx context.Context, dir string) (PackReport, error) {
	decks, err := s.store.PublicDecks(ctx)
	if err != nil {
		return PackReport{}, err
	}
	identity, err := s.store.PackIdentity(ctx)
	if err != nil {
		return PackReport{}, err
	}
	issues, err := s.verifier.Verify(ctx, dir, identity, decks)
	if err != nil {
		return PackReport{}, err
	}
	if issues == nil {
		issues = []string{}
	}
	return PackReport{OK: len(issues) == 0, TotalDecks: len(decks), Issues: issues}, nil
}

func (s *Service) SeedStarter(ctx context.Context) (StarterSeedResult, error) {
	return s.store.SeedStarter(ctx, false)
}

// Counts are unavailable before the required tables have been migrated.
var ErrIncompleteSchema = errors.New("incomplete schema")

func (s *Service) DBStatus(ctx context.Context) (Status, error) {
	migrations, err := s.store.MigrationStatus(ctx)
	if err != nil {
		return Status{}, err
	}
	counts, err := s.store.DatabaseCounts(ctx)
	if errors.Is(err, ErrIncompleteSchema) && len(migrations.Pending) > 0 {
		return Status{Migrations: migrations}, nil
	}
	if err != nil {
		return Status{}, err
	}
	return Status{Migrations: migrations, Counts: &counts}, nil
}
