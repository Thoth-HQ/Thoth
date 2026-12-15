package study

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/joho/godotenv"
	"thoth/backend/internal/db"
	"thoth/backend/internal/srs"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func testService(t *testing.T) *Service {
	t.Helper()
	_ = godotenv.Load("../../.env")
	_ = godotenv.Load("../../../.env")
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := db.Open(t.Context(), url)
	check(t, err)
	t.Cleanup(pool.Close)
	loc, err := time.LoadLocation("Europe/Amsterdam")
	check(t, err)
	s := New(pool, srs.New(), loc)
	s.now = func() time.Time { return time.Date(2026, 3, 28, 23, 59, 59, 0, loc) }
	return s
}

func user(t *testing.T, s *Service) int64 {
	t.Helper()
	var id int64
	check(t, s.pool.QueryRow(t.Context(), `INSERT INTO users(email,password_hash) VALUES($1,'!') RETURNING id`, fmt.Sprintf("study-%d@example.invalid", time.Now().UnixNano())).Scan(&id))
	t.Cleanup(func() {
		tag, err := s.pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, id)
		if err != nil || tag.RowsAffected() != 1 {
			t.Errorf("cleanup %d: %v", id, err)
		}
	})
	return id
}

func idFor(t *testing.T, s *Service, name string) int64 {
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
	if _, err := s.UpdateDeckSettings(ctx, u, general, DeckSettingsPatch{IsActive: new(false)}); err != ErrInvalidInput {
		t.Fatal(err)
	}
	concurrent(t, func(i int) error {
		_, err := s.UpdateDeckSettings(ctx, u, []int64{core, general}[i%2], DeckSettingsPatch{IsActive: new(true)})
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

func TestChoiceTiers(t *testing.T) {
	target := Choice{1, "noun", "food"}
	pool := []candidate{
		{target, "eten", true},
		{Choice{2, "noun", "meal"}, "Maaltijd", true},
		{Choice{3, "noun", "book"}, "boek", true},
		{Choice{4, "verb", "to say"}, "zeggen", true},
		{Choice{5, "noun", "chair"}, "stoel", false},
		{Choice{6, "verb", "to work"}, "werken", false},
	}
	for _, tc := range []struct {
		skip int
		want []int64
	}{
		{0, []int64{1, 3, 4, 5}}, {3, []int64{1, 4, 5, 6}}, {4, []int64{1, 5, 6}}, {5, []int64{1, 6}},
	} {
		got := choices(target, []string{"MAALTIJD"}, slices.Clone(pool[tc.skip:]))
		var ids []int64
		for _, c := range got {
			ids = append(ids, c.WordID)
			raw, err := json.Marshal(c)
			check(t, err)
			var fields map[string]any
			check(t, json.Unmarshal(raw, &fields))
			if len(fields) != 3 || fields["word_id"] == nil || fields["en"] != c.EN || fields["pos"] != c.POS {
				t.Fatal(string(raw))
			}
		}
		slices.Sort(ids)
		if !slices.Equal(ids, tc.want) {
			t.Fatal(ids)
		}
	}
}

func TestReflexiveSynonyms(t *testing.T) {
	target := Choice{1, "verb", "to be ashamed"}
	for _, synonym := range []string{"zich generen", "Generen (zich)"} {
		pool := []candidate{
			{Choice{2, "verb", "to feel embarrassed"}, "generen", true},
			{Choice{3, "verb", ""}, "werken", true},
		}
		if got := choices(target, []string{synonym}, pool); !slices.Equal(got, []Choice{target}) {
			t.Fatalf("%s: %v", synonym, got)
		}
	}
}

func contains(session LearnSessionResult, id int64) bool {
	return slices.ContainsFunc(session.Items, func(i LearnItem) bool { return i.Word.ID == id })
}

func TestSharedProgressAndGrammar(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	eten := idFor(t, s, "eten")
	found := map[string]bool{}
	for _, slug := range []string{"dutch-fiction", "dutch-core"} {
		_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, slug), DeckSettingsPatch{IsActive: new(true), HideArticleBeforeAnswer: new(true)})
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
			if len(item.Choices) != 4 || !slices.Contains(item.Choices, Choice{w.ID, w.POS, senses[0].EN}) {
				t.Fatal(item.Choices)
			}
		}
	}
	if len(found) != 3 {
		t.Fatal(found)
	}
	_, err := s.GraduateLearn(ctx, u, eten, false)
	check(t, err)
	d, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), DeckSettingsPatch{IsActive: new(true)})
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
	_, err = s.GraduateLearn(ctx, u, learned, false)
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
	_, err = s.UpdateWordFlags(ctx, u, last, WordFlagsPatch{Mastered: new(true)})
	check(t, err)
	session, err = s.LearnSession(ctx, u)
	check(t, err)
	assertEmptyArray(t, session, "items")
}

func assertEmptyArray(t *testing.T, result any, field string) {
	t.Helper()
	raw, err := json.Marshal(result)
	check(t, err)
	var fields map[string]json.RawMessage
	check(t, json.Unmarshal(raw, &fields))
	if string(fields[field]) != "[]" {
		t.Errorf("%T.%s = %s, want []", result, field, fields[field])
	}
}

func TestEmptyArrays(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	review, err := s.ReviewSession(ctx, u, nil)
	check(t, err)
	assertEmptyArray(t, review, "items")
	list, err := s.ListWords(ctx, u, "favorites", nil, 0, 0)
	check(t, err)
	assertEmptyArray(t, list, "items")

	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, `CREATE TEMP VIEW decks AS SELECT * FROM public.decks WHERE false`)
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	empty := New(pool, s.srs, s.loc)
	decks, err := empty.ListDecks(ctx, u)
	check(t, err)
	if decks == nil || len(decks) != 0 {
		t.Fatalf("decks = %#v", decks)
	}
	stats, err := empty.Stats(ctx, u, 30)
	check(t, err)
	assertEmptyArray(t, stats, "checkins")
	assertEmptyArray(t, stats, "decks")
}

func TestConcurrentGraduate(t *testing.T) {
	s := testService(t)
	u, ctx, w := user(t, s), t.Context(), idFor(t, s, "eten")
	var results [8]GraduateResult
	concurrent(t, func(i int) error {
		r, err := s.GraduateLearn(ctx, u, w, true)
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
	var graduates [8]GraduateResult
	concurrent(t, func(i int) error {
		var err error
		graduates[i], err = s.GraduateLearn(WithIdempotencyKey(ctx, " graduate "), u, w, false)
		return err
	})
	for _, g := range graduates {
		if g != graduates[0] || g.AlreadyGraduated || g.Reps != 1 {
			t.Fatal(g)
		}
	}
	now := time.Date(2026, 10, 25, 23, 59, 59, 0, s.loc)
	s.now = func() time.Time { return now }
	reviewCtx := WithIdempotencyKey(ctx, "review")
	var reviews [8]ReviewResult
	concurrent(t, func(i int) error {
		var err error
		reviews[i], err = s.SubmitReview(reviewCtx, u, w, srs.RatingAgain)
		return err
	})
	for _, r := range reviews {
		if !reflect.DeepEqual(r, reviews[0]) || r.AlreadyReviewed || r.Intervals == nil || r.Reps != 2 {
			t.Fatal(r)
		}
	}
	now = now.Add(time.Second)
	session, err := s.ReviewSession(ctx, u, nil)
	check(t, err)
	if len(session.Items) != 0 {
		t.Fatal("unfinished retest carried past local midnight")
	}
	replay, err := s.SubmitReview(reviewCtx, u, w, srs.RatingAgain)
	check(t, err)
	if !reflect.DeepEqual(replay, reviews[0]) {
		t.Fatal("review response changed after midnight", replay)
	}
	grad, err := s.GraduateLearn(WithIdempotencyKey(ctx, "graduate"), u, w, false)
	check(t, err)
	if grad != graduates[0] {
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
	_, err := s.UpdateDeckSettings(ctx, u, general, DeckSettingsPatch{DailyReviewLimit: new(2)})
	check(t, err)
	for _, id := range []int64{eten, fiets, idFor(t, s, "wagen")} {
		_, err := s.GraduateLearn(ctx, u, id, false)
		check(t, err)
	}
	now := time.Date(2026, 10, 25, 23, 59, 59, 0, s.loc)
	s.now = func() time.Time { return now }
	again, err := s.SubmitReview(ctx, u, eten, srs.RatingAgain)
	check(t, err)
	session, err := s.ReviewSession(ctx, u, nil)
	check(t, err)
	if len(session.Items) != 2 || session.Items[0].Word.ID == eten || session.Items[1].Word.ID != eten ||
		again.Intervals == nil || *again.Intervals != session.Items[1].Intervals {
		t.Fatal("expected one due card and updated retest preview", len(session.Items), again)
	}
	_, err = s.SubmitReview(ctx, u, fiets, srs.RatingAgain)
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
	for id, rating := range map[int64]srs.Rating{eten: srs.RatingGood, fiets: srs.RatingHard} {
		result, err := s.SubmitReview(ctx, u, id, rating)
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
	_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), DeckSettingsPatch{DailyNewLimit: new(1)})
	check(t, err)
	var results [8]GraduateResult
	var errs [8]error
	concurrent(t, func(i int) error {
		results[i], errs[i] = s.GraduateLearn(ctx, u, words[i%2], false)
		return nil
	})
	var winner GraduateResult
	fresh, blocked := 0, 0
	for i, r := range results {
		switch errs[i] {
		case ErrDailyLimitReached:
			blocked++
		case nil:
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
	retry, err := s.GraduateLearn(ctx, u, winner.WordID, true)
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
	for _, rating := range []srs.Rating{srs.RatingGood, srs.RatingHard} {
		t.Run(string(rating), func(t *testing.T) {
			s := testService(t)
			ctx, u, w := t.Context(), user(t, s), idFor(t, s, "eten")
			grad, err := s.GraduateLearn(ctx, u, w, false)
			check(t, err)
			if _, err := s.SubmitReview(ctx, u, w, rating); err != ErrNotDue {
				t.Fatal(err)
			}
			s.now = func() time.Time { return grad.DueAt }
			var results [8]ReviewResult
			concurrent(t, func(i int) error {
				r, err := s.SubmitReview(ctx, u, w, rating)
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
			date, _, _ := s.day(s.now())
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
	now := s.now()
	s.now = func() time.Time { return now.UTC() }
	_, err := s.UpdateDeckSettings(ctx, u, idFor(t, s, "dutch-general"), DeckSettingsPatch{DailyNewLimit: new(1)})
	check(t, err)
	for day := 1; day <= 2; day++ {
		session, err := s.LearnSession(ctx, u)
		check(t, err)
		if len(session.Items) != 1 {
			t.Fatal(len(session.Items))
		}
		_, err = s.GraduateLearn(ctx, u, session.Items[0].Word.ID, false)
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
		day, start, end := s.day(midnight.UTC())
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
	_, err := s.UpdateDeckSettings(ctx, a, core, DeckSettingsPatch{IsActive: new(true), DailyReviewLimit: new(1)})
	check(t, err)
	for _, w := range []int64{fiets, eten} {
		_, err = s.GraduateLearn(ctx, a, w, false)
		check(t, err)
	}
	_, err = s.UpdateWordFlags(ctx, a, eten, WordFlagsPatch{IsFavorite: new(true)})
	check(t, err)
	_, err = s.UpdateDeckSettings(ctx, a, general, DeckSettingsPatch{IsActive: new(true)})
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
	_, err = s.UpdateDeckSettings(ctx, a, core, DeckSettingsPatch{IsActive: new(true)})
	check(t, err)
	h, err := s.Home(ctx, a)
	check(t, err)
	if h.ReviewDue != 1 || h.CheckedInToday {
		t.Fatal(h)
	}
	r, err := s.SubmitReview(ctx, a, eten, srs.RatingAgain)
	check(t, err)
	if !r.DueAt.Equal(preview.Again.DueAt) || r.Reps != 2 {
		t.Fatal(r)
	}
	now = now.Add(24*time.Hour + 58*time.Minute)
	r, err = s.SubmitReview(ctx, a, eten, srs.RatingGood)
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
	if hb.CheckedInToday || hb.StreakDays != 0 || hb.ReviewDue != 0 || !contains(learn, eten) || len(review.Items) != 0 || stats.Totals != (Totals{}) || len(stats.Checkins) != 0 {
		t.Fatal(hb, stats)
	}
	for _, filter := range []string{"favorites", "mastered", "learned"} {
		list, err := s.ListWords(ctx, b, filter, nil, 0, 0)
		check(t, err)
		if list.Total != 0 || len(list.Items) != 0 {
			t.Fatal(filter)
		}
	}
	if _, err := s.SubmitReview(ctx, b, eten, srs.RatingGood); err != ErrNotLearned {
		t.Fatal(err)
	}
	flags, err := s.UpdateWordFlags(ctx, b, eten, WordFlagsPatch{Mastered: new(true)})
	check(t, err)
	if flags.IsFavorite || flags.Status != "mastered" {
		t.Fatal(flags)
	}
	now = now.Add(time.Minute)
	if _, err = s.SubmitReview(ctx, a, eten, srs.RatingHard); err != ErrNotDue {
		t.Fatalf("previous day's review allowed: %v", err)
	}
	_, err = s.SubmitReview(ctx, a, fiets, srs.RatingHard)
	check(t, err)
	stats, err = s.Stats(ctx, a, 2)
	check(t, err)
	if stats.Totals != (Totals{2, 0, 1}) || stats.StreakDays != 2 || !slices.Equal(stats.Checkins, []Checkin{{"2026-10-25", 0, 1}, {"2026-10-26", 0, 1}}) {
		t.Fatal(stats)
	}
}

func TestFlagsPaginationStats(t *testing.T) {
	s := testService(t)
	u, ctx := user(t, s), t.Context()
	fiets, eten := idFor(t, s, "fiets"), idFor(t, s, "eten")
	general := idFor(t, s, "dutch-general")
	_, err := s.GraduateLearn(ctx, u, eten, false)
	check(t, err)
	for _, id := range []int64{fiets, eten} {
		flags, err := s.UpdateWordFlags(ctx, u, id, WordFlagsPatch{Mastered: new(true), IsFavorite: new(true)})
		check(t, err)
		if flags.Status != "mastered" || !flags.IsFavorite {
			t.Fatal(flags)
		}
		if _, err := s.GraduateLearn(ctx, u, id, false); err != ErrWordMastered {
			t.Fatal(err)
		}
		if _, err := s.SubmitReview(ctx, u, id, srs.RatingGood); err != ErrNotLearned {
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
	if stats.Totals != (Totals{0, 2, 2}) || !slices.ContainsFunc(stats.Decks, func(d DeckSummary) bool { return d.ID == general && d.MasteredWords == 1 }) {
		t.Fatal(stats)
	}
	for id, status := range map[int64]string{fiets: "new", eten: "learned"} {
		flags, err := s.UpdateWordFlags(ctx, u, id, WordFlagsPatch{Mastered: new(false)})
		check(t, err)
		if flags.Status != status || !flags.IsFavorite {
			t.Fatal(flags)
		}
	}
	flags, err := s.UpdateWordFlags(ctx, u, eten, WordFlagsPatch{IsFavorite: new(false)})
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
	for _, patch := range []DeckSettingsPatch{{}, {DailyNewLimit: new(0)}, {DailyReviewLimit: new(-1)}} {
		if _, err := s.UpdateDeckSettings(ctx, u, missing, patch); err != ErrInvalidInput {
			t.Fatal(err)
		}
	}
	if _, err := s.UpdateDeckSettings(ctx, u, missing, DeckSettingsPatch{IsActive: new(true)}); err != ErrNotFound {
		t.Fatal(err)
	}
	if _, err := s.GraduateLearn(ctx, u, missing, false); err != ErrNotFound {
		t.Fatal(err)
	}
	if _, err := s.SubmitReview(ctx, u, missing, "easy"); err != ErrInvalidInput {
		t.Fatal(err)
	}
	if _, err := s.SubmitReview(ctx, u, missing, srs.RatingGood); err != ErrNotFound {
		t.Fatal(err)
	}
	if _, err := s.ReviewSession(ctx, u, &missing); err != ErrNotFound {
		t.Fatal(err)
	}
	if _, err := s.ListWords(ctx, u, "learned", &missing, 0, 0); err != ErrNotFound {
		t.Fatal(err)
	}
	if _, err := s.UpdateWordFlags(ctx, u, missing, WordFlagsPatch{}); err != ErrInvalidInput {
		t.Fatal(err)
	}
	if _, err := s.UpdateWordFlags(ctx, u, missing, WordFlagsPatch{IsFavorite: new(false)}); err != ErrNotFound {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		filter      string
		page, limit int
	}{{"all", 1, 20}, {"learned", -1, 1}, {"favorites", 1, 101}, {"mastered", 1, -1}} {
		if _, err := s.ListWords(ctx, u, tc.filter, nil, tc.page, tc.limit); err != ErrInvalidInput {
			t.Fatal(err)
		}
	}
	for _, days := range []int{-1, 366} {
		if _, err := s.Stats(ctx, u, days); err != ErrInvalidInput {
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
	date, _, _ := s.day(s.now())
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
