package infrapersistencestudio

import (
	"sync"
	"sync/atomic"
	"testing"

	"go.uber.org/goleak"

	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/testdb"
)

func TestMain(m *testing.M) { goleak.VerifyTestMain(m) }
func TestConcurrentPromotion(t *testing.T) {
	ctx := t.Context()
	pool := testdb.Fresh(t)
	_, err := pool.Exec(ctx, `INSERT INTO users(email,password_hash) VALUES ('a@example.invalid',''),('b@example.invalid','');
 INSERT INTO dict_entries(lemma,en_meaning) VALUES ('fiets','bicycle')`)
	if err != nil {
		t.Fatal(err)
	}
	repo := New(pool)
	var wg sync.WaitGroup
	var created, added atomic.Int64
	for i := range 12 {
		wg.Go(func() {
			out, err := repo.Promote(ctx, int64(1+i%2), d.Promotion{Lemma: "fiets", Sentence: &domainstudy.FavoriteExampleInput{NL: "Een fiets."}})
			if err != nil || out.Saved == nil || out.Word.EN != "bicycle" {
				t.Error(out, err)
				return
			}
			if out.Created {
				created.Add(1)
			}
			if out.Added {
				added.Add(1)
			}
		})
	}
	wg.Wait()
	var ok bool
	err = pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM words)=1 AND (SELECT count(*) FROM decks WHERE content_version=2)=2
 AND (SELECT count(*) FROM user_favorite_examples WHERE target_forms='["fiets"]')=2`).Scan(&ok)
	if err != nil || !ok || created.Load() != 1 || added.Load() != 2 {
		t.Fatal(ok, created.Load(), added.Load(), err)
	}
}
