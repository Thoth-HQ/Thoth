package infrapersistencecapture

import (
	"context"
	"crypto/rand"
	"fmt"
	"os"
	"testing"
	"time"

	a "thoth/backend/internal/application/capture"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/database"
)

func TestConcurrentQuota(t *testing.T) {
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
	var u int64
	if err = pool.QueryRow(ctx, "INSERT INTO users(email,password_hash) VALUES ($1,'') RETURNING id", rand.Text()+"@example.invalid").Scan(&u); err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(context.Background(), "DELETE FROM users WHERE id=$1", u)
	repo := New(pool)
	category, text, info := "other", "fiets", ""
	c := a.Change{Category: &category, Text: &text, Context: &info, Tokens: d.Extract(text), Path: "photo.jpg", Day: time.Now().UTC(), Limit: 1}
	ch := make(chan error, 2)
	for range 2 {
		go func() { _, err := repo.Save(ctx, u, c); ch <- err }()
	}
	x, y := <-ch, <-ch
	if !(x == nil && y == d.Quota || y == nil && x == d.Quota) {
		t.Fatal(x, y)
	}
}

func TestCaptureRepositoryDefaultsAndCommit(t *testing.T) {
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
	var u, activeDeckID int64
	if err = pool.QueryRow(ctx, "INSERT INTO users(email,password_hash) VALUES ($1,'') RETURNING id", rand.Text()+"@example.invalid").Scan(&u); err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(context.Background(), "DELETE FROM users WHERE id=$1", u)
	if err = pool.QueryRow(ctx, "SELECT id FROM decks WHERE slug='dutch-general'").Scan(&activeDeckID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "INSERT INTO user_deck_settings(user_id,deck_id,is_active) VALUES ($1,$2,true)", u, activeDeckID); err != nil {
		t.Fatal(err)
	}
	repo := New(pool)
	category, text := "other", "fiets"
	capture, err := repo.Save(ctx, u, a.Change{Category: &category, Text: &text, Tokens: d.Extract(text), Path: "photo.jpg"})
	if err != nil || len(capture.Words) != 1 || capture.Words[0].WordID == nil {
		t.Fatal(capture, err)
	}
	fietsID := *capture.Words[0].WordID
	first, err := repo.Commit(ctx, u, capture.ID, []int64{fietsID}, nil)
	if err != nil || first.DeckID <= 0 || first.Name != "Captured" || first.Added != 1 || first.Version != 2 {
		t.Fatal(first, err)
	}
	var slug string
	var active, captureActive bool
	if err = pool.QueryRow(ctx, `SELECT d.slug,
		(SELECT is_active FROM user_deck_settings WHERE user_id=$2 AND deck_id=$3),
		(SELECT is_active FROM user_deck_settings WHERE user_id=$2 AND deck_id=$1)
		FROM decks d WHERE d.id=$1`, first.DeckID, u, activeDeckID).Scan(&slug, &active, &captureActive); err != nil {
		t.Fatal(err)
	}
	if slug != "user-"+fmt.Sprint(u)+"-captured" || !active || captureActive {
		t.Fatal(slug, active, captureActive)
	}
	again, err := repo.Commit(ctx, u, capture.ID, []int64{fietsID}, nil)
	if err != nil || again.DeckID != first.DeckID || again.Added != 0 || again.Version != first.Version {
		t.Fatal("non-idempotent commit", again, err)
	}
	var levenID int64
	if err = pool.QueryRow(ctx, "SELECT id FROM words WHERE lemma='leven'").Scan(&levenID); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.Commit(ctx, u, capture.ID, []int64{levenID}, nil); err != d.Invalid {
		t.Fatal("word outside capture accepted", err)
	}
	if _, err = repo.Commit(ctx, u, capture.ID, []int64{fietsID}, &activeDeckID); err != d.Missing {
		t.Fatal("public deck accepted", err)
	}
}
