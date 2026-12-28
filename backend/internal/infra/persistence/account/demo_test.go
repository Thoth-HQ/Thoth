package infraaccount

import (
	"crypto/rand"
	"errors"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/infra/persistence/admin"
	"thoth/backend/internal/infra/security"
	"thoth/backend/internal/testdb"
)

func TestDemoStoreLifecycleAndIsolation(t *testing.T) {
	ctx := t.Context()
	pool := testdb.Fresh(t)
	if _, err := infraadmin.New(pool).SeedStarter(ctx, true); err != nil {
		t.Fatal(err)
	}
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
	if same, err := store.EnsureDemoUser(ctx, "changed@example.invalid", hash, "Demo"); err != nil || same.ID != demoUser.ID || same.Email != "changed@example.invalid" {
		t.Fatal(same, err)
	}
	if _, err := repo.UpdatePasswordByEmail(ctx, "changed@example.invalid", hash); !errors.Is(err, domainaccount.ErrNotFound) {
		t.Fatal(err)
	}
	otherUser, err := repo.Create(ctx, otherEmail, hash, "Other Learner")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.EnsureDemoUser(ctx, otherEmail, hash, "Demo"); !errors.Is(err, domainaccount.ErrDemoIsolation) {
		t.Fatal(err)
	}
	if _, err := store.ResetDemo(ctx, otherUser.ID, time.Now()); !errors.Is(err, domainaccount.ErrDemoForbidden) {
		t.Fatal(err)
	}
	if !demoUser.IsDemo || demoUser.Role != "user" {
		t.Fatalf("unexpected demo user: %+v", demoUser)
	}
	hasProgress, err := store.HasDemoProgress(ctx, demoUser.ID)
	if err != nil || hasProgress {
		t.Fatalf("expected empty initial demo state, got hasProgress=%v err=%v", hasProgress, err)
	}

	// Seed data for otherUser to ensure ResetDemo never touches it.
	if _, err := pool.Exec(ctx, `INSERT INTO user_preferences (user_id, auto_play) VALUES ($1, 'off')`, otherUser.ID); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	if _, err := store.ResetDemo(ctx, demoUser.ID, now); err != nil {
		t.Fatal(err)
	}
	// Mutate demo user with a custom deck to verify reset clears it.
	if _, err := pool.Exec(ctx, `INSERT INTO decks (slug, name, is_public, owner_user_id, source_type, level)
		VALUES ($1, 'Demo Custom', FALSE, $2, 'user', 'mixed')`, "demo-custom-"+strings.ToLower(rand.Text()), demoUser.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `WITH m AS (INSERT INTO studio_media_items(source,external_id,title,url,published_at)
 VALUES ('nos_news','42','Test','https://nos.nl/l/42',now()) RETURNING id)
 INSERT INTO user_studio_progress(user_id,media_item_id) SELECT u.id,m.id FROM m CROSS JOIN users u WHERE u.id IN ($1,$2)`, demoUser.ID, otherUser.ID); err != nil {
		t.Fatal(err)
	}
	// Calling ResetDemo again must be idempotent and wipe the custom deck.
	if _, err := store.ResetDemo(ctx, demoUser.ID, now); err != nil {
		t.Fatal(err)
	}

	var remaining int64
	if err := pool.QueryRow(ctx, `SELECT min(user_id) FROM user_studio_progress HAVING count(*)=1`).Scan(&remaining); err != nil || remaining != otherUser.ID {
		t.Fatal(remaining, err)
	}
	var versionsOK bool
	if err := pool.QueryRow(ctx, `SELECT learn_session_version=3 AND demo_session_version=3 AND
 (SELECT bool_and(schedule_version=1) FROM user_progress WHERE user_id=$1) FROM users WHERE id=$1`, demoUser.ID).Scan(&versionsOK); err != nil || !versionsOK {
		t.Fatal("demo versions", err)
	}

	var dueCount, masteredCount, favCount, sentCount, noteCount, customDeckCount, checkinCount int
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND status = 'learned' AND due_at <= $2),
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND status = 'mastered'),
		(SELECT count(*) FROM user_progress WHERE user_id = $1 AND is_favorite = TRUE),
		(SELECT count(*) FROM user_favorite_examples WHERE user_id = $1),
		(SELECT count(*) FROM user_word_notes WHERE user_id = $1),
		(SELECT count(*) FROM decks WHERE owner_user_id = $1 AND is_public = FALSE),
		(SELECT count(*) FROM daily_checkins WHERE user_id = $1)`, demoUser.ID, now).
		Scan(&dueCount, &masteredCount, &favCount, &sentCount, &noteCount, &customDeckCount, &checkinCount); err != nil {
		t.Fatal(err)
	}
	if dueCount != 6 || masteredCount != 2 || favCount != 3 || sentCount != 3 || noteCount != 2 || customDeckCount != 0 || checkinCount != 9 {
		t.Fatalf("unexpected golden state: due=%d mastered=%d fav=%d sents=%d notes=%d customDecks=%d checkins=%d",
			dueCount, masteredCount, favCount, sentCount, noteCount, customDeckCount, checkinCount)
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
