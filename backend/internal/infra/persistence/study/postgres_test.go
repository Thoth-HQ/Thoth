package infrastudy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/database"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

type fixture struct {
	*applicationstudy.Service
	pool *pgxpool.Pool
	loc  *time.Location
	now  func() time.Time
}

func testService(t *testing.T) *fixture {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := infradatabase.Open(t.Context(), url)
	check(t, err)
	t.Cleanup(pool.Close)
	loc, err := time.LoadLocation("Europe/Amsterdam")
	check(t, err)
	s := &fixture{pool: pool, loc: loc}
	s.Service = applicationstudy.NewWithClock(NewCatalog(pool, ""), NewProgress(pool), domainsrs.New(), loc, func() time.Time { return s.now() })
	s.now = func() time.Time { return time.Date(2026, 3, 28, 23, 59, 59, 0, loc) }
	return s
}

func user(t *testing.T, s *fixture) int64 {
	t.Helper()
	var id int64
	check(t, s.pool.QueryRow(t.Context(), `INSERT INTO users(email,password_hash) VALUES($1,'!') RETURNING id`, fmt.Sprintf("infra-study-%d@example.invalid", time.Now().UnixNano())).Scan(&id))
	t.Cleanup(func() {
		tag, err := s.pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, id)
		if err != nil || tag.RowsAffected() != 1 {
			t.Errorf("cleanup %d: %v", id, err)
		}
	})
	return id
}

func idFor(t *testing.T, s *fixture, name string) int64 {
	t.Helper()
	var id int64
	check(t, s.pool.QueryRow(t.Context(), `SELECT id FROM decks WHERE slug=$1 UNION ALL SELECT id FROM words WHERE lemma=$1`, name).Scan(&id))
	return id
}

func concurrent(t *testing.T, f func(int) error) {
	t.Helper()
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			<-start
			if err := f(i); err != nil {
				t.Error(err)
			}
		})
	}
	close(start)
	wg.Wait()
}

func TestActiveDeck(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	concurrent(t, func(_ int) error {
		h, err := s.Home(ctx, u)
		if err == nil && (h.ActiveDeck.Slug != "dutch-general" || h.CheckedInToday || h.LearnRemaining == 0) {
			return fmt.Errorf("home %+v", h)
		}
		return err
	})
	core, general := idFor(t, s, "dutch-core"), idFor(t, s, "dutch-general")
	if _, err := s.UpdateDeckSettings(ctx, u, general, domainstudy.DeckSettingsPatch{IsActive: new(false)}); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
	concurrent(t, func(i int) error {
		_, err := s.UpdateDeckSettings(ctx, u, []int64{core, general}[i%2], domainstudy.DeckSettingsPatch{IsActive: new(true)})
		return err
	})
	decks, err := s.ListDecks(ctx, u)
	check(t, err)
	active := 0
	for i, d := range decks {
		if d.IsActive {
			active++
		}
		if d.DailyNewLimit != 20 || d.DailyReviewLimit != 100 || d.HideArticleBeforeAnswer || i > 0 && decks[i-1].ID >= d.ID {
			t.Fatal(d)
		}
	}
	if active != 1 || len(decks) < 6 {
		t.Fatal(decks)
	}
}

func contains(session applicationstudy.LearnSessionResult, id int64) bool {
	return slices.ContainsFunc(session.Items, func(i applicationstudy.LearnItem) bool { return i.Word.ID == id })
}

func TestSharedProgressAndGrammar(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	eten := idFor(t, s, "eten")
	found := map[string]bool{}
	for _, slug := range []string{"dutch-fiction", "dutch-core"} {
		_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, slug), domainstudy.DeckSettingsPatch{IsActive: new(true), HideArticleBeforeAnswer: new(true)})
		check(t, err)
		session, err := s.LearnSession(ctx, u)
		check(t, err)
		if !session.HideArticleBeforeAnswer || session.Deck.Slug != slug {
			t.Fatal(slug)
		}
		for _, item := range session.Items {
			w := item.Word
			switch w.Lemma {
			case "eten", "leven", "wagen":
				if w.Article == nil || w.Plural == nil || len(w.Conjugations) == 0 || len(w.Poses) < 2 {
					t.Fatal(w.Lemma)
				}
				found[w.Lemma] = true
			}
			var senses []struct{ EN string }
			check(t, json.Unmarshal(w.Senses, &senses))
			if len(item.Choices) != 4 || !slices.Contains(item.Choices, domainstudy.Choice{WordID: w.ID, POS: w.POS, EN: senses[0].EN}) {
				t.Fatal(item.Choices)
			}
		}
	}
	if len(found) != 3 {
		t.Fatal(found)
	}
	_, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: eten, HadErrors: false})
	check(t, err)
	d, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), domainstudy.DeckSettingsPatch{IsActive: new(true)})
	check(t, err)
	session, err := s.LearnSession(ctx, u)
	check(t, err)
	if d.LearnedWords != 1 || contains(session, eten) || session.TodayLearned != 1 || len(session.Items) == 0 {
		t.Fatal(d)
	}
}

func TestLastNewWordChoices(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	session, err := s.LearnSession(ctx, u)
	check(t, err)
	if len(session.Items) < 2 {
		t.Fatal(len(session.Items))
	}
	last, learned := session.Items[0].Word.ID, session.Items[1].Word.ID
	_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: learned, HadErrors: false})
	check(t, err)
	_, err = s.pool.Exec(ctx, `INSERT INTO user_progress(user_id,word_id,status)
 SELECT $1,id,'mastered' FROM words WHERE id NOT IN ($2,$3)`, u, last, learned)
	check(t, err)
	session, err = s.LearnSession(ctx, u)
	check(t, err)
	if len(session.Items) != 1 || session.Items[0].Word.ID != last {
		t.Fatalf("expected only word %d, got %d items", last, len(session.Items))
	}
	choices := session.Items[0].Choices
	ids := map[int64]bool{}
	for _, c := range choices {
		ids[c.WordID] = true
	}
	if len(choices) != 4 || len(ids) != 4 || !ids[last] {
		t.Fatal(choices)
	}
	_, err = s.UpdateWordFlags(ctx, u, last, domainstudy.WordFlagsPatch{Mastered: new(true)})
	check(t, err)
	session, err = s.LearnSession(ctx, u)
	check(t, err)
	assertEmptyArray(t, session.Items)
}

func assertEmptyArray[T any](t *testing.T, items []T) {
	t.Helper()
	if items == nil || len(items) != 0 {
		t.Errorf("expected non-nil empty slice, got %#v", items)
	}
}

func TestEmptyArrays(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	review, err := s.ReviewSession(ctx, u, nil)
	check(t, err)
	assertEmptyArray(t, review.Items)
	list, err := s.ListWords(ctx, u, "favorites", nil, 0, 0)
	check(t, err)
	assertEmptyArray(t, list.Items)

	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW decks AS SELECT * FROM public.decks WHERE false`)
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	empty := applicationstudy.New(NewCatalog(pool, ""), NewProgress(pool), domainsrs.New(), s.loc)
	decks, err := empty.ListDecks(ctx, u)
	check(t, err)
	if decks == nil || len(decks) != 0 {
		t.Fatalf("decks = %#v", decks)
	}
	stats, err := empty.Stats(ctx, u, 30)
	check(t, err)
	assertEmptyArray(t, stats.Checkins)
	assertEmptyArray(t, stats.Decks)
}

func TestConcurrentGraduate(t *testing.T) {
	s := testService(t)
	u, ctx, w := user(t, s), t.Context(), idFor(t, s, "eten")
	var results [8]domainstudy.GraduateResult
	concurrent(t, func(i int) error {
		r, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: w, HadErrors: true})
		results[i] = r
		return err
	})
	fresh := 0
	for _, r := range results {
		if !r.AlreadyGraduated {
			fresh++
		}
		if r.Status != "learned" || r.Reps != 1 || !r.DueAt.Equal(results[0].DueAt) || !r.DueAt.After(s.now()) {
			t.Fatal(r)
		}
	}
	var logs, learned int
	check(t, s.pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM review_logs WHERE user_id=$1 AND word_id=$2),
 learned_count FROM daily_checkins WHERE user_id=$1 AND checkin_date='2026-03-28'`, u, w).Scan(&logs, &learned))
	if fresh != 1 || logs != 1 || learned != 1 {
		t.Fatal(fresh, logs, learned)
	}
}

func TestConcurrentIdempotencyKeys(t *testing.T) {
	s := testService(t)
	ctx, u, w := t.Context(), user(t, s), idFor(t, s, "eten")
	var graduates [8]domainstudy.GraduateResult
	concurrent(t, func(i int) error {
		var err error
		graduates[i], err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: w, HadErrors: false, OperationKey: " graduate "})
		return err
	})
	wantGraduate := graduates[0]
	wantGraduate.Replayed = true
	applied := 0
	for _, g := range graduates {
		if !g.Replayed {
			applied++
		}
		g.Replayed = true
		if g != wantGraduate || g.AlreadyGraduated || g.Reps != 1 {
			t.Fatal(g)
		}
	}
	if applied != 1 {
		t.Fatalf("applied %d graduations", applied)
	}
	now := time.Date(2026, 10, 25, 23, 59, 59, 0, s.loc)
	s.now = func() time.Time { return now }

	var reviews [8]domainstudy.ReviewResult
	concurrent(t, func(i int) error {
		var err error
		reviews[i], err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: w, Rating: domainsrs.RatingAgain, OperationKey: "review"})
		return err
	})
	wantReview := reviews[0]
	wantReview.Replayed = true
	applied = 0
	for _, r := range reviews {
		if !r.Replayed {
			applied++
		}
		r.Replayed = true
		if !reflect.DeepEqual(r, wantReview) || r.AlreadyReviewed || r.Intervals == nil || r.Reps != 2 {
			t.Fatal(r)
		}
	}
	if applied != 1 {
		t.Fatalf("applied %d reviews", applied)
	}
	now = now.Add(time.Second)
	session, err := s.ReviewSession(ctx, u, nil)
	check(t, err)
	if len(session.Items) != 0 {
		t.Fatal("unfinished retest carried past local midnight")
	}
	replay, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: w, Rating: domainsrs.RatingAgain, OperationKey: "review"})
	check(t, err)
	if !reflect.DeepEqual(replay, wantReview) {
		t.Fatal("review response changed after midnight", replay)
	}
	grad, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: w, HadErrors: false, OperationKey: "graduate"})
	check(t, err)
	if grad != wantGraduate {
		t.Fatal("graduation replay returned later review state", grad)
	}
	var reps, logs, learned, reviewed int
	check(t, s.pool.QueryRow(ctx, `SELECT
 (SELECT reps FROM user_progress WHERE user_id=$1 AND word_id=$2),
 (SELECT count(*) FROM review_logs WHERE user_id=$1 AND word_id=$2),
 sum(learned_count),sum(reviewed_count) FROM daily_checkins WHERE user_id=$1`, u, w).
		Scan(&reps, &logs, &learned, &reviewed))
	if reps != 2 || logs != 2 || learned != 1 || reviewed != 1 {
		t.Fatal(reps, logs, learned, reviewed)
	}
}

func TestReviewSessionRetests(t *testing.T) {
	s := testService(t)
	ctx, u := t.Context(), user(t, s)
	general := idFor(t, s, "dutch-general")
	eten, fiets := idFor(t, s, "eten"), idFor(t, s, "fiets")
	_, err := s.UpdateDeckSettings(ctx, u, general, domainstudy.DeckSettingsPatch{DailyReviewLimit: new(2)})
	check(t, err)
	for _, id := range []int64{eten, fiets, idFor(t, s, "wagen")} {
		_, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: id, HadErrors: false})
		check(t, err)
	}
	now := time.Date(2026, 10, 25, 23, 59, 59, 0, s.loc)
	s.now = func() time.Time { return now }
	again, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: eten, Rating: domainsrs.RatingAgain})
	check(t, err)
	session, err := s.ReviewSession(ctx, u, nil)
	check(t, err)
	if len(session.Items) != 2 || session.Items[0].Word.ID == eten || session.Items[1].Word.ID != eten ||
		again.Intervals == nil || *again.Intervals != session.Items[1].Intervals {
		t.Fatal("expected one due card and updated retest preview", len(session.Items), again)
	}
	_, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: fiets, Rating: domainsrs.RatingAgain})
	check(t, err)
	session, err = s.ReviewSession(ctx, u, &general)
	check(t, err)
	if session.TodayReviewed != 2 || len(session.Items) != 1 || session.Items[0].Word.ID != eten {
		t.Fatal("deck-filtered retest at daily limit", session.TodayReviewed, len(session.Items))
	}
	// A card can become due on the same local day when daylight saving time ends.
	_, err = s.pool.Exec(ctx, `UPDATE user_progress SET due_at=$3 WHERE user_id=$1 AND word_id=$2`, u, eten, now)
	check(t, err)
	session, err = s.ReviewSession(ctx, u, nil)
	check(t, err)
	if len(session.Items) != 2 || session.Items[0].Word.ID != eten || session.Items[1].Word.ID != fiets {
		t.Fatal("expected both retests exactly once", len(session.Items))
	}
	for id, rating := range map[int64]domainsrs.Rating{eten: domainsrs.RatingGood, fiets: domainsrs.RatingHard} {
		result, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: id, Rating: rating})
		check(t, err)
		if result.AlreadyReviewed || result.Intervals != nil {
			t.Fatal(result)
		}
	}
	session, err = s.ReviewSession(ctx, u, nil)
	check(t, err)
	if session.TodayReviewed != 2 || len(session.Items) != 0 {
		t.Fatal("resolved retest or over-quota card returned", session.TodayReviewed, len(session.Items))
	}
}

func TestConcurrentDailyNewLimit(t *testing.T) {
	s := testService(t)
	ctx, u := t.Context(), user(t, s)
	words := []int64{idFor(t, s, "eten"), idFor(t, s, "fiets")}
	_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), domainstudy.DeckSettingsPatch{DailyNewLimit: new(1)})
	check(t, err)
	var results [8]domainstudy.GraduateResult
	var errs [8]error
	concurrent(t, func(i int) error {
		results[i], errs[i] = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: words[i%2], HadErrors: false})
		return nil
	})
	var winner domainstudy.GraduateResult
	fresh, blocked := 0, 0
	for i, r := range results {
		switch {
		case errors.Is(errs[i], domainstudy.ErrDailyLimitReached):
			blocked++
		case errs[i] == nil:
			if !r.AlreadyGraduated {
				winner = r
				fresh++
			}
		default:
			t.Fatal(errs[i])
		}
	}
	if fresh != 1 || blocked != 4 {
		t.Fatal(fresh, blocked)
	}
	retry, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: winner.WordID, HadErrors: true})
	check(t, err)
	winner.AlreadyGraduated = true
	if retry != winner {
		t.Fatal(retry, winner)
	}
	var progress, logs, learned int
	check(t, s.pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM user_progress WHERE user_id=$1),
 (SELECT count(*) FROM review_logs WHERE user_id=$1 AND mode='learn'),
 learned_count FROM daily_checkins WHERE user_id=$1 AND checkin_date='2026-03-28'`, u).Scan(&progress, &logs, &learned))
	if progress != 1 || logs != 1 || learned != 1 {
		t.Fatal(progress, logs, learned)
	}
}

func TestConcurrentReviewRetries(t *testing.T) {
	for _, rating := range []domainsrs.Rating{domainsrs.RatingGood, domainsrs.RatingHard} {
		t.Run(string(rating), func(t *testing.T) {
			s := testService(t)
			ctx, u, w := t.Context(), user(t, s), idFor(t, s, "eten")
			grad, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: w, HadErrors: false})
			check(t, err)
			if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: w, Rating: rating}); !errors.Is(err, domainstudy.ErrNotDue) {
				t.Fatal(err)
			}
			s.now = func() time.Time { return grad.DueAt }
			var results [8]domainstudy.ReviewResult
			concurrent(t, func(i int) error {
				r, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: w, Rating: rating})
				results[i] = r
				return err
			})
			fresh := 0
			for _, r := range results {
				if !r.AlreadyReviewed {
					fresh++
				}
				if r.WordID != w || r.Status != "learned" || r.Reps != 2 || r.Lapses != 0 || !r.DueAt.Equal(results[0].DueAt) {
					t.Fatal(r)
				}
			}
			var logs, reps, reviewed int
			date := domainstudy.LocalDay(s.now(), s.loc).Date
			check(t, s.pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM review_logs WHERE user_id=$1 AND word_id=$2 AND mode='review'),
 (SELECT reps FROM user_progress WHERE user_id=$1 AND word_id=$2),
 reviewed_count FROM daily_checkins WHERE user_id=$1 AND checkin_date=$3`, u, w, date).Scan(&logs, &reps, &reviewed))
			if fresh != 1 || logs != 1 || reps != 2 || reviewed != 1 {
				t.Fatal(fresh, logs, reps, reviewed)
			}
		})
	}
}

func TestLocalDayAndLimits(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	now := s.now().UTC()
	s.now = func() time.Time { return now }
	_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), domainstudy.DeckSettingsPatch{DailyNewLimit: new(1)})
	check(t, err)
	for day := 1; day <= 2; day++ {
		session, err := s.LearnSession(ctx, u)
		check(t, err)
		if len(session.Items) != 1 {
			t.Fatal(len(session.Items))
		}
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: session.Items[0].Word.ID, HadErrors: false})
		check(t, err)
		session, err = s.LearnSession(ctx, u)
		check(t, err)
		h, err := s.Home(ctx, u)
		check(t, err)
		if session.Items == nil || len(session.Items) != 0 || h.LearnRemaining != 0 || !h.CheckedInToday || h.StreakDays != day {
			t.Fatal(h)
		}
		if day == 1 {
			now = now.Add(time.Second)
		}
	}
	for _, tc := range []struct {
		date  string
		hours int
	}{{"2026-03-29", 23}, {"2026-10-25", 25}} {
		midnight, err := time.ParseInLocation(time.DateOnly, tc.date, s.loc)
		check(t, err)
		window := domainstudy.LocalDay(midnight.UTC(), s.loc)
		day, start, end := window.Date, window.Start, window.End
		if day != tc.date || !start.Equal(midnight) || end.Sub(start) != time.Duration(tc.hours)*time.Hour {
			t.Fatal(day, start, end)
		}
	}
	now = now.AddDate(0, 0, 1)
	h, err := s.Home(ctx, u)
	check(t, err)
	if h.StreakDays != 2 || h.CheckedInToday {
		t.Fatal(h)
	}
	stats, err := s.Stats(ctx, u, 2)
	check(t, err)
	if len(stats.Checkins) != 1 || stats.Checkins[0].Date != "2026-03-29" || stats.StreakDays != 2 {
		t.Fatal(stats)
	}
	now = now.AddDate(0, 0, 1)
	h, err = s.Home(ctx, u)
	check(t, err)
	if h.StreakDays != 0 {
		t.Fatal(h)
	}
}

func TestReviewsAndIsolation(t *testing.T) {
	s := testService(t)
	a, b, ctx := user(t, s), user(t, s), t.Context()
	core, general := idFor(t, s, "dutch-core"), idFor(t, s, "dutch-general")
	fiets, eten := idFor(t, s, "fiets"), idFor(t, s, "eten")
	_, err := s.UpdateDeckSettings(ctx, a, core, domainstudy.DeckSettingsPatch{IsActive: new(true), DailyReviewLimit: new(1)})
	check(t, err)
	for _, w := range []int64{fiets, eten} {
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: w, HadErrors: false})
		check(t, err)
	}
	_, err = s.UpdateWordFlags(ctx, a, eten, domainstudy.WordFlagsPatch{IsFavorite: new(true)})
	check(t, err)
	_, err = s.UpdateDeckSettings(ctx, a, general, domainstudy.DeckSettingsPatch{IsActive: new(true)})
	check(t, err)
	now := time.Date(2026, 10, 25, 0, 1, 0, 0, s.loc)
	s.now = func() time.Time { return now }
	all, err := s.ReviewSession(ctx, a, nil)
	check(t, err)
	filtered, err := s.ReviewSession(ctx, a, &general)
	check(t, err)
	if len(all.Items) != 2 || len(filtered.Items) != 1 || filtered.Items[0].Word.ID != eten {
		t.Fatal(len(all.Items), len(filtered.Items))
	}
	preview := filtered.Items[0].Intervals
	if preview.Again.Label == "" || preview.Good.IntervalSeconds <= 0 || preview.Hard.DueAt.Before(now) {
		t.Fatal(preview)
	}
	_, err = s.UpdateDeckSettings(ctx, a, core, domainstudy.DeckSettingsPatch{IsActive: new(true)})
	check(t, err)
	h, err := s.Home(ctx, a)
	check(t, err)
	if h.ReviewDue != 1 || h.CheckedInToday {
		t.Fatal(h)
	}
	r, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: eten, Rating: domainsrs.RatingAgain})
	check(t, err)
	if !r.DueAt.Equal(preview.Again.DueAt) || r.Reps != 2 {
		t.Fatal(r)
	}
	now = now.Add(24*time.Hour + 58*time.Minute)
	r, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: eten, Rating: domainsrs.RatingGood})
	check(t, err)
	if r.Reps != 3 {
		t.Fatal(r)
	}
	var logs int
	check(t, s.pool.QueryRow(ctx, `SELECT count(*) FROM review_logs WHERE user_id=$1 AND word_id=$2 AND mode='review'`, a, eten).Scan(&logs))
	session, err := s.ReviewSession(ctx, a, nil)
	check(t, err)
	h, err = s.Home(ctx, a)
	check(t, err)
	if logs != 2 || session.TodayReviewed != 1 || session.Items == nil || len(session.Items) != 0 || h.ReviewDue != 0 || !h.CheckedInToday {
		t.Fatal(logs, h)
	}
	hb, err := s.Home(ctx, b)
	check(t, err)
	decks, err := s.ListDecks(ctx, b)
	check(t, err)
	for _, d := range decks {
		if d.LearnedWords != 0 || d.MasteredWords != 0 || d.DailyReviewLimit != 100 || d.IsActive != (d.ID == general) {
			t.Fatal(d)
		}
	}
	learn, err := s.LearnSession(ctx, b)
	check(t, err)
	review, err := s.ReviewSession(ctx, b, nil)
	check(t, err)
	stats, err := s.Stats(ctx, b, 0)
	check(t, err)
	if hb.CheckedInToday || hb.StreakDays != 0 || hb.ReviewDue != 0 || !contains(learn, eten) || len(review.Items) != 0 || stats.Totals != (domainstudy.Totals{}) || len(stats.Checkins) != 0 {
		t.Fatal(hb, stats)
	}
	for _, filter := range []string{"favorites", "mastered", "learned"} {
		list, err := s.ListWords(ctx, b, filter, nil, 0, 0)
		check(t, err)
		if list.Total != 0 || len(list.Items) != 0 {
			t.Fatal(filter)
		}
	}
	if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: b, WordID: eten, Rating: domainsrs.RatingGood}); !errors.Is(err, domainstudy.ErrNotLearned) {
		t.Fatal(err)
	}
	flags, err := s.UpdateWordFlags(ctx, b, eten, domainstudy.WordFlagsPatch{Mastered: new(true)})
	check(t, err)
	if flags.IsFavorite || flags.Status != "mastered" {
		t.Fatal(flags)
	}
	now = now.Add(time.Minute)
	if _, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: eten, Rating: domainsrs.RatingHard}); !errors.Is(err, domainstudy.ErrNotDue) {
		t.Fatalf("previous day's review allowed: %v", err)
	}
	_, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: fiets, Rating: domainsrs.RatingHard})
	check(t, err)
	stats, err = s.Stats(ctx, a, 2)
	check(t, err)
	if stats.Totals != (domainstudy.Totals{Learned: 2, Favorites: 1}) || stats.StreakDays != 2 || !slices.Equal(stats.Checkins, []domainstudy.Checkin{{Date: "2026-10-25", ReviewedCount: 1}, {Date: "2026-10-26", ReviewedCount: 1}}) {
		t.Fatal(stats)
	}
}

func TestFlagsPaginationStats(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	fiets, eten := idFor(t, s, "fiets"), idFor(t, s, "eten")
	general := idFor(t, s, "dutch-general")
	_, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: eten, HadErrors: false})
	check(t, err)
	for _, id := range []int64{fiets, eten} {
		flags, err := s.UpdateWordFlags(ctx, u, id, domainstudy.WordFlagsPatch{Mastered: new(true), IsFavorite: new(true)})
		check(t, err)
		if flags.Status != "mastered" || !flags.IsFavorite {
			t.Fatal(flags)
		}
		if _, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: id, HadErrors: false}); !errors.Is(err, domainstudy.ErrWordMastered) {
			t.Fatal(err)
		}
		if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: id, Rating: domainsrs.RatingGood}); !errors.Is(err, domainstudy.ErrNotLearned) {
			t.Fatal(err)
		}
	}
	first, err := s.ListWords(ctx, u, "favorites", nil, 1, 1)
	check(t, err)
	second, err := s.ListWords(ctx, u, "favorites", nil, 2, 1)
	check(t, err)
	if first.Total != 2 || len(first.Items) != 1 || len(second.Items) != 1 || first.Items[0].ID == second.Items[0].ID {
		t.Fatal(first.Total, second.Total)
	}
	list, err := s.ListWords(ctx, u, "mastered", &general, 0, 0)
	check(t, err)
	if list.Total != 1 || list.Items[0].ID != eten || list.Limit != 20 || list.Page != 1 {
		t.Fatal(list.Total)
	}
	stats, err := s.Stats(ctx, u, 0)
	check(t, err)
	if stats.Totals != (domainstudy.Totals{Mastered: 2, Favorites: 2}) || !slices.ContainsFunc(stats.Decks, func(d domainstudy.DeckSummary) bool { return d.ID == general && d.MasteredWords == 1 }) {
		t.Fatal(stats)
	}
	for id, status := range map[int64]string{fiets: "new", eten: "learned"} {
		flags, err := s.UpdateWordFlags(ctx, u, id, domainstudy.WordFlagsPatch{Mastered: new(false)})
		check(t, err)
		if flags.Status != status || !flags.IsFavorite {
			t.Fatal(flags)
		}
	}
	flags, err := s.UpdateWordFlags(ctx, u, eten, domainstudy.WordFlagsPatch{IsFavorite: new(false)})
	check(t, err)
	if flags.IsFavorite || flags.Status != "learned" {
		t.Fatal(flags)
	}
	list, err = s.ListWords(ctx, u, "learned", &general, 1, 20)
	check(t, err)
	if list.Total != 1 || list.Items[0].ID != eten || list.Items[0].DueAt == nil {
		t.Fatal(list.Total)
	}
}

func TestValidation(t *testing.T) {
	s := testService(t)
	ctx, u := t.Context(), user(t, s)
	missing := int64(-1)
	for _, patch := range []domainstudy.DeckSettingsPatch{{}, {DailyNewLimit: new(0)}, {DailyReviewLimit: new(-1)}} {
		if _, err := s.UpdateDeckSettings(ctx, u, missing, patch); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
	if _, err := s.UpdateDeckSettings(ctx, u, missing, domainstudy.DeckSettingsPatch{IsActive: new(true)}); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: missing, HadErrors: false}); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: missing, Rating: "easy"}); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
	if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: missing, Rating: domainsrs.RatingGood}); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.ReviewSession(ctx, u, &missing); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.ListWords(ctx, u, "learned", &missing, 0, 0); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.UpdateWordFlags(ctx, u, missing, domainstudy.WordFlagsPatch{}); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
	if _, err := s.UpdateWordFlags(ctx, u, missing, domainstudy.WordFlagsPatch{IsFavorite: new(false)}); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		filter      string
		page, limit int
	}{{"all", 1, 20}, {"learned", -1, 1}, {"favorites", 1, 101}, {"mastered", 1, -1}} {
		if _, err := s.ListWords(ctx, u, tc.filter, nil, tc.page, tc.limit); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
	for _, days := range []int{-1, 366} {
		if _, err := s.Stats(ctx, u, days); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
}

func TestHomeBoundedQuotas(t *testing.T) {
	s := testService(t)
	ctx := context.Background()
	u := user(t, s)

	h0, err := s.Home(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	if h0.LearnRemaining < 2 {
		t.Fatalf("expected >= 2 unlearned words in active deck, got %d", h0.LearnRemaining)
	}

	// Mark 4 words (preferring words outside active deck) as learned & due relative to service clock.
	if _, err := s.pool.Exec(ctx, `INSERT INTO user_progress (user_id, word_id, status, due_at)
SELECT $1, w.id, 'learned', $2::timestamptz - interval '1 hour'
FROM words w
LEFT JOIN deck_words dw ON dw.word_id=w.id AND dw.deck_id=$3
ORDER BY CASE WHEN dw.word_id IS NULL THEN 0 ELSE 1 END, w.id
LIMIT 4`, u, s.now(), h0.ActiveDeck.ID); err != nil {
		t.Fatal(err)
	}

	// Lower quotas below available counts (1 new, 2 review) and verify Home bounds both cleanly.
	if _, err := s.pool.Exec(ctx, `UPDATE user_deck_settings
SET daily_new_limit=1, daily_review_limit=2
WHERE user_id=$1 AND deck_id=$2`, u, h0.ActiveDeck.ID); err != nil {
		t.Fatal(err)
	}
	h1, err := s.Home(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	if h1.LearnRemaining != 1 || h1.ReviewDue != 2 {
		t.Fatalf("want LearnRemaining=1 ReviewDue=2, got %d %d", h1.LearnRemaining, h1.ReviewDue)
	}

	// Exhaust both daily quotas and verify Home returns 0.
	date := domainstudy.LocalDay(s.now(), s.loc).Date
	if _, err := s.pool.Exec(ctx, `INSERT INTO daily_checkins (user_id, checkin_date, learned_count, reviewed_count)
VALUES ($1, $2, 1, 2)`, u, date); err != nil {
		t.Fatal(err)
	}
	h2, err := s.Home(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	if h2.LearnRemaining != 0 || h2.ReviewDue != 0 {
		t.Fatalf("want exhausted LearnRemaining=0 ReviewDue=0, got %d %d", h2.LearnRemaining, h2.ReviewDue)
	}

	// Exceed limits (TodayLearned > DailyNewLimit) to verify over-quota stays clamped at 0.
	if _, err := s.pool.Exec(ctx, `UPDATE daily_checkins
SET learned_count=2, reviewed_count=3
WHERE user_id=$1 AND checkin_date=$2`, u, date); err != nil {
		t.Fatal(err)
	}
	h3, err := s.Home(ctx, u)
	if err != nil {
		t.Fatal(err)
	}
	if h3.LearnRemaining != 0 || h3.ReviewDue != 0 {
		t.Fatalf("want over-quota LearnRemaining=0 ReviewDue=0, got %d %d", h3.LearnRemaining, h3.ReviewDue)
	}
}

func TestOperationScopeAndStoredResponse(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	eten, fiets := idFor(t, s, "eten"), idFor(t, s, "fiets")
	at := time.Date(2026, 3, 29, 0, 1, 0, 123456789, s.loc)
	input := applicationstudy.GraduateInput{UserID: a, WordID: eten, OperationKey: "same", OccurredAt: at}
	grad, err := s.GraduateLearn(ctx, input)
	check(t, err)
	input.WordID = fiets
	if _, err := s.GraduateLearn(ctx, input); !errors.Is(err, domainstudy.ErrConflict) {
		t.Fatal(err)
	}
	if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: eten, Rating: domainsrs.RatingGood, OperationKey: "same"}); !errors.Is(err, domainstudy.ErrConflict) {
		t.Fatal(err)
	}
	input.UserID = b
	other, err := s.GraduateLearn(ctx, input)
	check(t, err)
	if other.WordID != fiets || other.AlreadyGraduated {
		t.Fatal(other)
	}
	var logged time.Time
	check(t, s.pool.QueryRow(ctx, `SELECT reviewed_at FROM review_logs WHERE user_id=$1 AND word_id=$2 AND mode='learn'`, a, eten).Scan(&logged))
	if logged != at.UTC().Truncate(time.Microsecond) {
		t.Fatal(logged)
	}
	review := applicationstudy.ReviewInput{UserID: a, WordID: eten, Rating: domainsrs.RatingAgain, OccurredAt: grad.DueAt, OperationKey: "again"}
	_, err = s.SubmitReview(ctx, review)
	check(t, err)
	review.Rating, review.OperationKey = domainsrs.RatingHard, "hard"
	_, err = s.SubmitReview(ctx, review)
	check(t, err)

	read := func(key string) map[string]json.RawMessage {
		t.Helper()
		var body map[string]json.RawMessage
		check(t, s.pool.QueryRow(ctx, `SELECT response FROM study_operations WHERE user_id=$1 AND operation_key=$2`, a, key).Scan(&body))
		return body
	}
	assertKeys := func(body map[string]json.RawMessage, keys ...string) {
		t.Helper()
		if len(body) != len(keys) {
			t.Fatalf("expected fields %v, got %v", keys, body)
		}
		for _, k := range keys {
			if _, ok := body[k]; !ok {
				t.Fatalf("missing field %s", k)
			}
		}
	}
	assertKeys(read("same"), "word_id", "status", "due_at", "reps", "lapses", "sync_seq", "already_graduated")
	assertKeys(read("hard"), "word_id", "status", "due_at", "reps", "lapses", "sync_seq", "consecutive_lapses", "already_reviewed")
	again := read("again")
	assertKeys(again, "word_id", "status", "due_at", "reps", "lapses", "sync_seq", "consecutive_lapses", "already_reviewed", "intervals")
	var intervals map[string]json.RawMessage
	check(t, json.Unmarshal(again["intervals"], &intervals))
	assertKeys(intervals, "good", "hard", "again")
	for _, raw := range intervals {
		var interval map[string]json.RawMessage
		check(t, json.Unmarshal(raw, &interval))
		assertKeys(interval, "due_at", "interval_seconds", "label")
	}
}

func TestDeckWordConcurrentEdits(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	d, err := s.CreateDeck(ctx, a, domainstudy.CustomDeck{Name: "My deck"})
	check(t, err)
	ids := []int64{idFor(t, s, "eten"), idFor(t, s, "fiets")}
	concurrent(t, func(i int) error {
		_, err := s.SetDeckWord(ctx, a, d.ID, ids[i%2], new("Section"))
		return err
	})
	pack, err := s.DeckPack(ctx, a, d.ID, nil)
	check(t, err)
	if pack.ContentVersion != 3 || len(pack.Words) != 2 {
		t.Fatal(pack)
	}
	var distinct int
	check(t, s.pool.QueryRow(ctx, `SELECT count(DISTINCT sort_order) FROM deck_words WHERE deck_id=$1`, d.ID).Scan(&distinct))
	if distinct != 2 {
		t.Fatal(distinct)
	}
	if _, err := s.SetDeckWord(ctx, b, d.ID, ids[0], nil); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.DeckPack(ctx, b, d.ID, func(int) bool { t.Fatal("private version exposed"); return true }); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := s.UpdateDeckSettings(ctx, a, d.ID, domainstudy.DeckSettingsPatch{IsActive: new(true)}); err != nil {
		t.Fatal(err)
	}
	session, err := s.LearnSession(ctx, a)
	check(t, err)
	if len(session.Items) != 2 || session.Deck.ID != d.ID || session.Deck.IsPublic || session.Deck.ContentVersion != 3 {
		t.Fatal(session.Deck)
	}
	concurrent(t, func(i int) error {
		_, err := s.SetDeckWord(ctx, a, d.ID, ids[i%2], nil)
		return err
	})
	pack, err = s.DeckPack(ctx, a, d.ID, nil)
	check(t, err)
	if pack.ContentVersion != 5 || len(pack.Words) != 0 {
		t.Fatal(pack)
	}
	check(t, s.DeleteDeck(ctx, a, d.ID))
	var slug string
	check(t, s.pool.QueryRow(ctx, `SELECT d.slug FROM user_deck_settings u JOIN decks d ON d.id=u.deck_id WHERE u.user_id=$1 AND u.is_active`, a).Scan(&slug))
	if slug != "dutch-general" {
		t.Fatal(slug)
	}
}

func TestProgressSyncAndCompactQueue(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	word := idFor(t, s, "eten")
	deck, err := s.CreateDeck(ctx, a, domainstudy.CustomDeck{Name: "Review"})
	check(t, err)
	_, err = s.SetDeckWord(ctx, a, deck.ID, word, new(""))
	check(t, err)
	flags, err := s.UpdateWordFlags(ctx, a, word, domainstudy.WordFlagsPatch{IsFavorite: new(true)})
	check(t, err)
	_, err = s.pool.Exec(ctx, `UPDATE user_progress SET consecutive_lapses=4 WHERE user_id=$1 AND word_id=$2`, a, word)
	check(t, err)
	input := applicationstudy.GraduateInput{UserID: a, WordID: word, OperationKey: "learn"}
	g, err := s.GraduateLearn(ctx, input)
	check(t, err)
	if flags.SyncSeq <= 0 || g.SyncSeq <= flags.SyncSeq {
		t.Fatal(flags, g)
	}
	assertProgress := func(seq int64, lapses int) {
		t.Helper()
		page, err := s.PullProgress(ctx, a, 0, 500)
		check(t, err)
		if page.NextSeq != seq || len(page.Items) != 1 || page.Items[0].ConsecutiveLapses != lapses || !page.Items[0].IsFavorite {
			t.Fatal(page)
		}
		other, err := s.PullProgress(ctx, b, 0, 500)
		check(t, err)
		assertEmptyArray(t, other.Items)
	}
	assertProgress(g.SyncSeq, 0)
	s.now = func() time.Time { return g.DueAt }
	last := g.SyncSeq
	for i, rating := range []domainsrs.Rating{domainsrs.RatingAgain, domainsrs.RatingAgain, domainsrs.RatingHard} {
		session, err := s.ReviewSession(ctx, a, &deck.ID)
		check(t, err)
		compact, err := s.ReviewQueue(ctx, a, &deck.ID)
		check(t, err)
		if len(compact.Items) != 1 || len(session.Items) != 1 || compact.Items[0].Word.ID != word || compact.Items[0].Word.Lemma != "" ||
			session.Items[0].Word.Lemma != "eten" || compact.Items[0].Intervals != session.Items[0].Intervals {
			t.Fatal(session, compact)
		}
		review := applicationstudy.ReviewInput{UserID: a, WordID: word, Rating: rating, OperationKey: fmt.Sprint(i)}
		result, err := s.SubmitReview(ctx, review)
		check(t, err)
		replay, err := s.SubmitReview(ctx, review)
		check(t, err)
		if result.SyncSeq <= last || replay.SyncSeq != result.SyncSeq {
			t.Fatal(result, replay)
		}
		last = result.SyncSeq
		assertProgress(last, []int{1, 2, 0}[i])
	}
	replay, err := s.GraduateLearn(ctx, input)
	check(t, err)
	input.OperationKey = ""
	duplicate, err := s.GraduateLearn(ctx, input)
	check(t, err)
	if replay.SyncSeq != g.SyncSeq || duplicate.SyncSeq != last || !duplicate.AlreadyGraduated {
		t.Fatal(replay, duplicate)
	}
}

func TestOwnedFallbackWithoutPublicDecks(t *testing.T) {
	s := testService(t)
	ctx, uid := t.Context(), user(t, s)
	first, err := s.CreateDeck(ctx, uid, domainstudy.CustomDeck{Name: "One"})
	check(t, err)
	second, err := s.CreateDeck(ctx, uid, domainstudy.CustomDeck{Name: "Two"})
	check(t, err)
	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW decks AS SELECT * FROM public.decks WHERE NOT is_public`)
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	repo := NewProgress(pool)
	active, err := repo.EnsureActiveDeck(ctx, uid)
	check(t, err)
	if active.ID != first.ID {
		t.Fatal(active)
	}
	check(t, repo.DeleteDeck(ctx, uid, first.ID))
	var id int64
	check(t, pool.QueryRow(ctx, `SELECT deck_id FROM user_deck_settings WHERE user_id=$1 AND is_active`, uid).Scan(&id))
	if id != second.ID {
		t.Fatal(id)
	}
}

func TestConcurrentReviewLimit(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), domainstudy.DeckSettingsPatch{DailyReviewLimit: new(1)})
	check(t, err)
	words := []int64{idFor(t, s, "eten"), idFor(t, s, "fiets")}
	for _, id := range words {
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: id})
		check(t, err)
	}
	now := s.now().AddDate(0, 1, 0)
	s.now = func() time.Time { return now }
	results := make(chan error, 2)
	for _, id := range words {
		go func() {
			r, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: id, Rating: domainsrs.RatingAgain})
			if err == nil && r.ConsecutiveLapses != 1 {
				err = fmt.Errorf("lapses: %d", r.ConsecutiveLapses)
			}
			results <- err
		}()
	}
	a, b := <-results, <-results
	if (a != nil || !errors.Is(b, domainstudy.ErrConflict)) && (b != nil || !errors.Is(a, domainstudy.ErrConflict)) {
		t.Fatal(a, b)
	}
	var reviewed, logs int
	check(t, s.pool.QueryRow(ctx, `SELECT sum(reviewed_count),(SELECT count(*) FROM review_logs WHERE user_id=$1 AND mode='review') FROM daily_checkins WHERE user_id=$1`, u).Scan(&reviewed, &logs))
	if reviewed != 1 || logs != 1 {
		t.Fatal(reviewed, logs)
	}
}

func TestOperationPayloadMismatch(t *testing.T) {
	s := testService(t)
	uid, ctx, id := user(t, s), t.Context(), idFor(t, s, "eten")
	learn := applicationstudy.GraduateInput{UserID: uid, WordID: id, OperationKey: "learn", DurationMS: new(100)}
	grad, err := s.GraduateLearn(ctx, learn)
	check(t, err)
	changed := learn
	changed.HadErrors = true
	if _, err = s.GraduateLearn(ctx, changed); !errors.Is(err, domainstudy.ErrConflict) {
		t.Fatal(err)
	}
	changed = learn
	changed.DurationMS = new(101)
	if _, err = s.GraduateLearn(ctx, changed); !errors.Is(err, domainstudy.ErrConflict) {
		t.Fatal(err)
	}
	_, err = s.pool.Exec(ctx, "UPDATE study_operations SET request_hash='' WHERE user_id=$1 AND operation_key='learn'", uid)
	check(t, err)
	grad.Replayed = true
	if got, err := s.GraduateLearn(ctx, changed); err != nil || got != grad {
		t.Fatal(got, err)
	}
	review := applicationstudy.ReviewInput{UserID: uid, WordID: id, OperationKey: "review", Rating: domainsrs.RatingHard, OccurredAt: grad.DueAt}
	_, err = s.SubmitReview(ctx, review)
	check(t, err)
	for i := range 3 {
		changed := review
		switch i {
		case 0:
			changed.AllowEarly = true
		case 1:
			changed.Rating = domainsrs.RatingAgain
		case 2:
			changed.DurationMS = new(99)
		}
		if _, err = s.SubmitReview(ctx, changed); !errors.Is(err, domainstudy.ErrConflict) {
			t.Fatal(i, err)
		}
	}
}

func TestAllowEarlyRespectsDailyReviewLimit(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), domainstudy.DeckSettingsPatch{DailyReviewLimit: new(1)})
	check(t, err)
	a, b, c := idFor(t, s, "eten"), idFor(t, s, "fiets"), idFor(t, s, "wagen")
	for _, id := range []int64{a, b, c} {
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: u, WordID: id})
		check(t, err)
	}
	_, err = s.pool.Exec(ctx, `UPDATE user_progress SET consecutive_lapses=2 WHERE user_id=$1 AND word_id=$2`, u, c)
	check(t, err)
	now := s.now().AddDate(0, 1, 0)
	s.now = func() time.Time { return now }
	if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: a, Rating: domainsrs.RatingAgain}); err != nil {
		t.Fatal(err)
	}
	// Non-weak due card cannot bypass exhausted daily_review_limit using allow_early.
	if _, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: b, Rating: domainsrs.RatingGood, AllowEarly: true}); !errors.Is(err, domainstudy.ErrConflict) {
		t.Fatalf("expected ErrConflict for non-weak card past daily limit, got %v", err)
	}
	// Same-day retest of an already reviewed card still succeeds.
	if res, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: a, Rating: domainsrs.RatingGood}); err != nil || res.Reps != 3 {
		t.Fatalf("same-day retest failed: %+v, err=%v", res, err)
	}
	// Weak card (consecutive_lapses >= 2) with allow_early still succeeds past daily limit.
	if res, err := s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: u, WordID: c, Rating: domainsrs.RatingGood, AllowEarly: true}); err != nil || res.Reps != 2 {
		t.Fatalf("weak allow_early failed: %+v, err=%v", res, err)
	}
	var reviewed int
	check(t, s.pool.QueryRow(ctx, `SELECT coalesce(sum(reviewed_count),0) FROM daily_checkins WHERE user_id=$1`, u).Scan(&reviewed))
	if reviewed != 2 {
		t.Fatalf("unexpected reviewed count: %d", reviewed)
	}
}
