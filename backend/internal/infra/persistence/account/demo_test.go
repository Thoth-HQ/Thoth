package infraaccount

import (
	"context"
	"crypto/rand"
	"os"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/security"
)

func TestDemoStoreLifecycleAndIsolation(t *testing.T) {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	ctx := t.Context()
	pool, err := infradatabase.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	loc, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Fatal(err)
	}
	store := NewDemo(pool, domainsrs.New(), loc)
	repo := New(pool)

	demoEmail := "demo-test-" + strings.ToLower(rand.Text()) + "@example.invalid"
	otherEmail := "other-test-" + strings.ToLower(rand.Text()) + "@example.invalid"
	hash, err := infrasecurity.BcryptHasher{}.Hash(ctx, rand.Text())
	if err != nil {
		t.Fatal(err)
	}
	demoUser, err := store.EnsureDemoUser(ctx, demoEmail, hash, "Demo Learner")
	if err != nil {
		t.Fatal(err)
	}
	otherUser, err := repo.Create(ctx, otherEmail, hash, "Other Learner")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = ANY($1::bigint[])`, []int64{demoUser.ID, otherUser.ID})
	})

	if !demoUser.IsDemo || demoUser.Role != "user" {
		t.Fatalf("unexpected demo user: %+v", demoUser)
	}
	_, hasProgress, err := store.DemoState(ctx, demoUser.ID)
	if err != nil || hasProgress {
		t.Fatalf("expected empty initial demo state, got hasProgress=%v err=%v", hasProgress, err)
	}

	// Seed data for otherUser to ensure ResetDemo never touches it.
	if _, err := pool.Exec(ctx, `INSERT INTO user_preferences (user_id, auto_play) VALUES ($1, 'off')`, otherUser.ID); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	if err := store.ResetDemo(ctx, demoUser.ID, now); err != nil {
		t.Fatal(err)
	}
	// Mutate demo user with a custom deck to verify reset clears it.
	if _, err := pool.Exec(ctx, `INSERT INTO decks (slug, name, is_public, owner_user_id, source_type, level)
		VALUES ($1, 'Demo Custom', FALSE, $2, 'user', 'mixed')`, "demo-custom-"+strings.ToLower(rand.Text()), demoUser.ID); err != nil {
		t.Fatal(err)
	}
	// Calling ResetDemo again must be idempotent and wipe the custom deck.
	if err := store.ResetDemo(ctx, demoUser.ID, now); err != nil {
		t.Fatal(err)
	}

	var dueCount, weakCount, masteredCount, favCount, mistakeCount, sentCount, noteCount, customDeckCount, checkinCount int
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND status = 'learned' AND due_at <= $2),
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND status = 'learned' AND consecutive_lapses >= 2),
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND status = 'mastered'),
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND is_favorite = TRUE),
		(SELECT count(*) FROM user_mistakes WHERE user_id = $1 AND state IN ('open', 'clearing')),
		(SELECT count(*) FROM user_favorite_examples WHERE user_id = $1),
		(SELECT count(*) FROM user_word_notes WHERE user_id = $1),
		(SELECT count(*) FROM decks WHERE owner_user_id = $1 AND is_public = FALSE),
		(SELECT count(*) FROM daily_checkins WHERE user_id = $1)`, demoUser.ID, now).
		Scan(&dueCount, &weakCount, &masteredCount, &favCount, &mistakeCount, &sentCount, &noteCount, &customDeckCount, &checkinCount); err != nil {
		t.Fatal(err)
	}
	if dueCount == 0 || weakCount == 0 || masteredCount == 0 || favCount == 0 || mistakeCount == 0 || sentCount == 0 || noteCount == 0 || customDeckCount != 0 || checkinCount != 9 {
		t.Fatalf("unexpected golden state: due=%d weak=%d mastered=%d fav=%d mistakes=%d sents=%d notes=%d customDecks=%d checkins=%d",
			dueCount, weakCount, masteredCount, favCount, mistakeCount, sentCount, noteCount, customDeckCount, checkinCount)
	}

	// Ensure active deck still has at least one unlearned word.
	var newCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM deck_words dw
		JOIN user_deck_settings s ON s.deck_id = dw.deck_id AND s.user_id = $1 AND s.is_active = TRUE
		LEFT JOIN user_progress p ON p.user_id = $1 AND p.word_id = dw.word_id
		WHERE COALESCE(p.status, 'new') = 'new'`, demoUser.ID).Scan(&newCount); err != nil {
		t.Fatal(err)
	}
	if newCount == 0 {
		t.Fatal("expected at least one unlearned word in active demo deck")
	}

	// Ensure every seeded word reference belongs to a public deck.
	var nonPublicRefs int
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM user_progress p WHERE p.user_id = $1 AND NOT EXISTS (
			SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id WHERE dw.word_id = p.word_id AND d.is_public = TRUE
		)) +
		(SELECT count(*) FROM user_word_notes n WHERE n.user_id = $1 AND NOT EXISTS (
			SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id WHERE dw.word_id = n.word_id AND d.is_public = TRUE
		)) +
		(SELECT count(*) FROM user_mistakes m JOIN learning_targets t ON t.id = m.target_id
		 WHERE m.user_id = $1 AND t.word_id IS NOT NULL AND NOT EXISTS (
			SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id WHERE dw.word_id = t.word_id AND d.is_public = TRUE
		))`, demoUser.ID).Scan(&nonPublicRefs); err != nil {
		t.Fatal(err)
	}
	if nonPublicRefs != 0 {
		t.Fatalf("found %d demo references outside public decks", nonPublicRefs)
	}

	// Ensure other user's preferences were untouched.
	var otherAutoPlay string
	if err := pool.QueryRow(ctx, `SELECT auto_play FROM user_preferences WHERE user_id = $1`, otherUser.ID).Scan(&otherAutoPlay); err != nil || otherAutoPlay != "off" {
		t.Fatalf("other user was affected: auto_play=%q err=%v", otherAutoPlay, err)
	}
}
