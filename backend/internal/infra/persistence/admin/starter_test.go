package infraadmin

import (
	"slices"
	"testing"

	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/testdb"
)

func TestSeedStarter(t *testing.T) {
	ctx := t.Context()
	pool := testdb.Fresh(t)
	repo := New(pool)
	first, err := repo.SeedStarter(ctx, true)
	if err != nil || first.Skipped || first.DeckID < 1 || first.Slug != "dutch-essentials" ||
		first.WordsInserted != 100 || first.DeckWordsLinked != 100 || first.DictEntries < 150 ||
		first.DictForms <= first.DictEntries || first.CorpusSentences < 50 {
		t.Fatal(first, err)
	}

	wordIDs := func() []int64 {
		t.Helper()
		var ids []int64
		var sections, ordered int
		err := pool.QueryRow(ctx, `SELECT array_agg(word_id ORDER BY sort_order), count(DISTINCT section),
			count(DISTINCT sort_order) FILTER (WHERE sort_order BETWEEN 1 AND 100)
			FROM deck_words WHERE deck_id = $1`, first.DeckID).Scan(&ids, &sections, &ordered)
		if err != nil || len(ids) != 100 || sections != 6 || ordered != 100 {
			t.Fatal(len(ids), sections, ordered, err)
		}
		return ids
	}
	before := wordIDs()
	skipped, err := repo.SeedStarter(ctx, true)
	if err != nil || skipped != (applicationadmin.StarterSeedResult{Slug: first.Slug, Skipped: true}) {
		t.Fatal(skipped, err)
	}
	repeat, err := repo.SeedStarter(ctx, false)
	if err != nil || repeat != (applicationadmin.StarterSeedResult{Slug: first.Slug, DeckID: first.DeckID}) || !slices.Equal(before, wordIDs()) {
		t.Fatal(repeat, err)
	}
}

func TestSeedStarterPreservesExistingWord(t *testing.T) {
	ctx := t.Context()
	pool := testdb.Fresh(t)
	repo := New(pool)
	const senses = `[{"pos":"verb","nl":"eigen tekst","en":"custom meaning"}]`
	var userID, wordID int64
	if err := pool.QueryRow(ctx, `INSERT INTO users (email,password_hash) VALUES ('learner@example.invalid','disabled') RETURNING id`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO words (lemma,senses,examples) VALUES ('eten',$1,'[]') RETURNING id`, senses).Scan(&wordID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO user_progress (user_id,word_id,status,is_favorite,reps) VALUES ($1,$2,'mastered',true,7)`, userID, wordID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO decks (slug,name) VALUES ('dutch-general','General')`); err != nil {
		t.Fatal(err)
	}

	skipped, err := repo.SeedStarter(ctx, true)
	if err != nil || !skipped.Skipped {
		t.Fatal(skipped, err)
	}
	seeded, err := repo.SeedStarter(ctx, false)
	if err != nil || seeded.Skipped || seeded.WordsInserted != 99 || seeded.DeckWordsLinked != 100 {
		t.Fatal(seeded, err)
	}
	var preserved bool
	err = pool.QueryRow(ctx, `SELECT EXISTS (
		SELECT 1 FROM words w JOIN deck_words dw ON w.id = dw.word_id
		JOIN user_progress p ON p.word_id = w.id AND p.user_id = $1
		WHERE w.id = $2 AND w.lemma = 'eten' AND w.senses = $3::jsonb AND dw.deck_id = $4
		  AND p.status = 'mastered' AND p.is_favorite AND p.reps = 7)`, userID, wordID, senses, seeded.DeckID).Scan(&preserved)
	if err != nil || !preserved {
		t.Fatal("existing word or progress changed", err)
	}

	// Both default-selection paths must favour the starter over the older public deck.
	if err := repo.queries.ActivateFallbackDeck(ctx, sqlcdb.ActivateFallbackDeckParams{UserID: userID}); err != nil {
		t.Fatal(err)
	}
	checkActive := func() {
		t.Helper()
		var activeID int64
		err := pool.QueryRow(ctx, `SELECT deck_id FROM user_deck_settings WHERE user_id = $1 AND is_active`, userID).Scan(&activeID)
		if err != nil || activeID != seeded.DeckID {
			t.Fatal(activeID, err)
		}
	}
	checkActive()
	if _, err := pool.Exec(ctx, `UPDATE user_deck_settings SET is_active = FALSE WHERE user_id = $1`, userID); err != nil {
		t.Fatal(err)
	}
	if err := repo.queries.ActivateFallbackDeck(ctx, sqlcdb.ActivateFallbackDeckParams{UserID: userID}); err != nil {
		t.Fatal(err)
	}
	checkActive()
}

func TestSeedStarterRejectsPrivateSlug(t *testing.T) {
	ctx := t.Context()
	pool := testdb.Fresh(t)
	_, err := pool.Exec(ctx, `WITH owner AS (
		INSERT INTO users (email, password_hash) VALUES ('owner@example.invalid', 'disabled') RETURNING id
	) INSERT INTO decks (slug, name, is_public, owner_user_id)
	SELECT 'dutch-essentials', 'Personal', false, id FROM owner`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := New(pool).SeedStarter(ctx, false); err == nil {
		t.Fatal("expected a private slug conflict")
	}
	counts, err := New(pool).DatabaseCounts(ctx)
	if err != nil || counts.PrivateDecks != 1 || counts.PublicDecks != 0 || counts.Words != 0 {
		t.Fatal(counts, err)
	}
}

func TestStarterBackfill(t *testing.T) {
	ctx := t.Context()
	pool := testdb.Fresh(t)
	repo := New(pool)
	if _, err := repo.SeedStarter(ctx, true); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := pool.QueryRow(ctx, `UPDATE words SET senses=jsonb_set(senses #- '{0,zh}','{0,en}','"custom"'),
 examples=jsonb_set(examples #- '{1,zh}','{0,zh}','"保留"'), morphology=morphology-'summary_zh' WHERE lemma='eten' RETURNING id`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := repo.SeedStarter(ctx, false); err != nil {
			t.Fatal(err)
		}
		var ok bool
		if err := pool.QueryRow(ctx, `SELECT content_version=2 AND senses#>>'{0,zh}'='吃' AND senses#>>'{0,en}'='custom'
 AND examples#>>'{0,zh}'='保留' AND examples#>>'{1,zh}'<>'' AND morphology->>'summary_zh'<>''
 FROM words w JOIN deck_words dw ON dw.word_id=w.id JOIN decks d ON d.id=dw.deck_id WHERE w.id=$1`, id).Scan(&ok); err != nil || !ok {
			t.Fatal(ok, err)
		}
	}
}
