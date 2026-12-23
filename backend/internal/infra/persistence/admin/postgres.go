package infraadmin

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/packs"
)

type Repository struct {
	pool    *pgxpool.Pool
	queries *sqlcdb.Queries
}

var _ applicationadmin.Store = (*Repository)(nil)
var _ applicationadmin.PackVerifier = (*Repository)(nil)

func New(pool *pgxpool.Pool) *Repository {
	return &Repository{pool: pool, queries: sqlcdb.New(pool)}
}

func (r *Repository) PublicDecks(ctx context.Context) ([]applicationadmin.PublicDeck, error) {
	rows, err := r.queries.ListPublicDecksForPackVerify(ctx)
	if err != nil {
		return nil, err
	}
	decks := make([]applicationadmin.PublicDeck, len(rows))
	for i, row := range rows {
		decks[i] = applicationadmin.PublicDeck(row)
	}
	return decks, nil
}

func (r *Repository) PackIdentity(ctx context.Context) (string, error) {
	return r.queries.PackIdentity(ctx)
}

func (r *Repository) DatabaseCounts(ctx context.Context) (applicationadmin.Counts, error) {
	row, err := r.queries.AdminDatabaseCounts(ctx)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && (pgErr.Code == "42P01" || pgErr.Code == "42703") {
		return applicationadmin.Counts{}, applicationadmin.ErrIncompleteSchema
	}
	return applicationadmin.Counts(row), err
}

func (r *Repository) MigrationStatus(ctx context.Context) (applicationadmin.Migrations, error) {
	info, err := infradatabase.MigrationStatus(ctx, r.pool)
	return applicationadmin.Migrations(info), err
}

func (*Repository) Verify(ctx context.Context, dir, identity string, decks []applicationadmin.PublicDeck) ([]string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return []string{"cannot open packs directory"}, nil
	}
	defer func() { _ = root.Close() }()
	m, err := infrapacks.ReadManifest(root)
	if err != nil {
		return []string{err.Error()}, nil
	}
	if m.Packs == nil {
		return []string{"invalid manifest.json: missing packs"}, nil
	}
	var issues []string
	if m.Identity == "" || m.Identity != identity {
		issues = append(issues, "pack_identity mismatch")
	}
	entries := make(map[int64]infrapacks.Entry, len(m.Packs))
	for _, entry := range m.Packs {
		if _, ok := entries[entry.DeckID]; ok {
			issues = append(issues, fmt.Sprintf("duplicate deck %d", entry.DeckID))
		}
		entries[entry.DeckID] = entry
	}
	for _, deck := range decks {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entry, ok := entries[deck.ID]
		if !ok {
			issues = append(issues, fmt.Sprintf("missing deck %d", deck.ID))
			continue
		}
		delete(entries, deck.ID)
		name := infrapacks.Filename(deck.Slug, int(deck.ContentVersion))
		if !infrapacks.ValidSlug(deck.Slug) || entry.Slug != deck.Slug || entry.Version != int(deck.ContentVersion) ||
			entry.WordCount == nil || *entry.WordCount != deck.WordCount || (entry.Path != "" && entry.Path != name) {
			issues = append(issues, fmt.Sprintf("stale metadata for deck %d", deck.ID))
			continue
		}
		if problem := verifyFile(root, name, entry); problem != "" {
			issues = append(issues, name+": "+problem)
		}
	}
	for _, entry := range m.Packs {
		if _, extra := entries[entry.DeckID]; extra {
			issues = append(issues, fmt.Sprintf("unexpected deck %d", entry.DeckID))
			delete(entries, entry.DeckID)
		}
	}
	return issues, nil
}

func verifyFile(root *os.Root, name string, entry infrapacks.Entry) string {
	info, err := root.Stat(name)
	if err != nil || !info.Mode().IsRegular() {
		return "missing or not a regular file"
	}
	if entry.Bytes == nil || *entry.Bytes != info.Size() {
		return "size mismatch"
	}
	f, err := root.Open(name)
	if err != nil {
		return "cannot open file"
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil || n != *entry.Bytes {
		return "read failed or size changed"
	}
	if !strings.EqualFold(entry.SHA256, hex.EncodeToString(h.Sum(nil))) {
		return "sha256 mismatch"
	}
	return ""
}
