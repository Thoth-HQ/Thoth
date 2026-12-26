package infraadmin

import (
	"os"
	"path/filepath"
	"testing"

	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/packs"
)

func TestAdminStore(t *testing.T) {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	ctx := t.Context()
	pool, err := infradatabase.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	repo := New(pool)
	decks, err := repo.PublicDecks(ctx)
	if err != nil || len(decks) != 6 {
		t.Fatal(decks, err)
	}
	for i, d := range decks {
		if d.ID <= 0 || d.WordCount == 0 || i > 0 && d.ID <= decks[i-1].ID {
			t.Fatal(d)
		}
	}
	identity, err := repo.PackIdentity(ctx)
	if err != nil || len(identity) != 64 {
		t.Fatal(err)
	}
	counts, err := repo.DatabaseCounts(ctx)
	if err != nil || counts.PublicDecks != 6 || counts.DictEntries != 138944 || counts.Words != 20 {
		t.Fatal(counts, err)
	}
	status, err := repo.MigrationStatus(ctx)
	if err != nil || len(status.Pending)+len(status.Applied) != 14 {
		t.Fatal(status, err)
	}
}

func TestVerifyFileRequiresRegularFileInsideRoot(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	if err := os.Symlink(filepath.Join(t.TempDir(), "file"), filepath.Join(dir, "external")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".", "external", "../escape"} {
		if got := verifyFile(root, name, infrapacks.Entry{}); got != "missing or not a regular file" {
			t.Fatal(name, got)
		}
	}
}
