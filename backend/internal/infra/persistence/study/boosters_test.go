package infrastudy

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

func TestPreferencesConcurrentPatchAndIsolation(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	defaults := domainstudy.Preferences{AutoPlay: "all", ArticleColors: true, SyllableBreaks: true}
	p, err := s.Preferences(ctx, a)
	check(t, err)
	if p != defaults {
		t.Fatal(p)
	}
	patches := []domainstudy.PreferencesPatch{{AutoPlay: new("off")}, {ArticleColors: new(false)}, {SyllableBreaks: new(false)}, {ReviewBatchSize: new(50)}}
	concurrent(t, func(i int) error {
		_, err := s.UpdatePreferences(ctx, a, patches[i%len(patches)])
		return err
	})
	want := domainstudy.Preferences{AutoPlay: "off", ReviewBatchSize: 50}
	for uid, expected := range map[int64]domainstudy.Preferences{a: want, b: defaults} {
		h, err := s.Home(ctx, uid)
		check(t, err)
		stats, err := s.Stats(ctx, uid, 1)
		check(t, err)
		if h.Preferences != expected || stats.Preferences != expected {
			t.Fatal(h.Preferences, stats.Preferences)
		}
	}
	p, err = s.UpdatePreferences(ctx, a, domainstudy.PreferencesPatch{ReviewBatchSize: new(0)})
	check(t, err)
	if p != (domainstudy.Preferences{AutoPlay: "off"}) {
		t.Fatal(p)
	}
}

func TestWordNotesIsolationAndPagination(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	eten, fiets := idFor(t, s, "eten"), idFor(t, s, "fiets")
	absent := domainstudy.WordNote{WordID: eten}
	n, err := s.WordNote(ctx, a, eten)
	check(t, err)
	if n != absent {
		t.Fatal(n)
	}
	for _, note := range []string{"", "text"} {
		if _, err := s.SetWordNote(ctx, a, 1<<60, note); !errors.Is(err, domainstudy.ErrNotFound) {
			t.Fatal(err)
		}
	}
	if _, err := s.WordNote(ctx, a, 1<<60); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	for _, in := range []struct {
		uid, id int64
		note    string
	}{{a, eten, "old"}, {b, eten, "private"}, {a, fiets, "second"}, {a, eten, " updated "}} {
		n, err = s.SetWordNote(ctx, in.uid, in.id, in.note)
		check(t, err)
		if n.UpdatedAt == nil || n.WordID != in.id {
			t.Fatal(n)
		}
	}
	for i, word := range []int64{eten, fiets} {
		items, total, err := s.ListWordNotes(ctx, a, i+1, 1)
		check(t, err)
		if total != 2 || len(items) != 1 || items[0].WordID != word || items[0].Note != []string{"updated", "second"}[i] || items[0].EN == "" || items[0].Article == nil || items[0].AudioWordURL == nil {
			t.Fatal(items, total)
		}
	}
	for range 2 {
		n, err = s.SetWordNote(ctx, a, eten, " \n")
		check(t, err)
		if n != absent {
			t.Fatal(n)
		}
	}
	n, err = s.WordNote(ctx, b, eten)
	check(t, err)
	if n.Note != "private" {
		t.Fatal(n)
	}
	n, err = s.WordNote(ctx, a, eten)
	check(t, err)
	if n != absent {
		t.Fatal(n)
	}
	items, total, err := s.ListWordNotes(ctx, a, 2, 1)
	check(t, err)
	assertEmptyArray(t, items)
	if total != 1 {
		t.Fatal(total)
	}
}

func TestFavoriteExampleDeduplicationAndOwnership(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	in := domainstudy.FavoriteExampleInput{WordID: new(idFor(t, s, "eten")), NL: "  Wij eten. ", EN: " We eat. ", AudioURL: new("/audio/example.mp3")}
	var created [8]bool
	var saved [8]domainstudy.FavoriteExample
	concurrent(t, func(i int) error {
		var err error
		saved[i], created[i], err = s.SaveFavoriteExample(ctx, a, in)
		return err
	})
	inserts := 0
	for i, item := range saved {
		if created[i] {
			inserts++
		}
		if item.ID == 0 || item.NL != "Wij eten." || item.EN != "We eat." || item.SourceType != "word_example" || !reflect.DeepEqual(item, saved[0]) {
			t.Fatal(item)
		}
	}
	if inserts != 1 {
		t.Fatal(inserts)
	}
	other, inserted, err := s.SaveFavoriteExample(ctx, b, in)
	check(t, err)
	if !inserted || other.ID == saved[0].ID {
		t.Fatal(other)
	}
	in.EN = "We are eating."
	updated, inserted, err := s.SaveFavoriteExample(ctx, a, in)
	check(t, err)
	if inserted || updated.ID != saved[0].ID || updated.CreatedAt != saved[0].CreatedAt || updated.EN != in.EN {
		t.Fatal(updated)
	}
	in.WordID = new(int64(1 << 60))
	if _, _, err = s.SaveFavoriteExample(ctx, a, in); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	manual, _, err := s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: "Hallo", SourceType: "manual"})
	check(t, err)
	for i, want := range []domainstudy.FavoriteExample{manual, updated} {
		items, total, err := s.ListFavoriteExamples(ctx, a, i+1, 1)
		check(t, err)
		if total != 2 || len(items) != 1 || !reflect.DeepEqual(items[0], want) {
			t.Fatal(items, total)
		}
	}
	if err := s.DeleteFavoriteExample(ctx, b, updated.ID); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	check(t, s.DeleteFavoriteExample(ctx, a, updated.ID))
	if err := s.DeleteFavoriteExample(ctx, a, updated.ID); !errors.Is(err, domainstudy.ErrNotFound) {
		t.Fatal(err)
	}
	items, total, err := s.ListFavoriteExamples(ctx, b, 1, 20)
	check(t, err)
	if total != 1 || !reflect.DeepEqual(items, []domainstudy.FavoriteExample{other}) {
		t.Fatal(items, total)
	}
}

func TestArticlePracticeVisibility(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	deck, err := s.CreateDeck(ctx, a, domainstudy.CustomDeck{Name: "Nouns"})
	check(t, err)
	private := idFor(t, s, "fiets")
	// Hide public memberships for this word only on the test connections.
	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, fmt.Sprintf(`CREATE TEMP VIEW deck_words AS
			SELECT * FROM deck_words WHERE word_id <> %d OR deck_id = %d`, private, deck.ID))
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	practice := applicationstudy.New(NewCatalog(pool, ""), NewProgress(pool), domainsrs.New(), s.loc)
	eten := idFor(t, s, "eten")
	for _, id := range []int64{private, eten} {
		_, err = s.SetDeckWord(ctx, a, deck.ID, id, new(""))
		check(t, err)
	}
	_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: eten})
	check(t, err)
	for _, uid := range []int64{a, b} {
		items, err := practice.ArticlePractice(ctx, uid, 60)
		check(t, err)
		seen := map[int64]bool{}
		for _, item := range items {
			if seen[item.WordID] || item.Article == nil || (*item.Article != "de" && *item.Article != "het") || item.EN == "" {
				t.Fatal(item)
			}
			seen[item.WordID] = true
		}
		if !seen[eten] || seen[private] != (uid == a) {
			t.Fatal(uid, seen)
		}
	}
	items, err := practice.ArticlePractice(ctx, a, 1)
	check(t, err)
	if len(items) != 1 || items[0].WordID != eten {
		t.Fatal(items)
	}
}

func TestWeakReviewQueueAndBatch(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	eten, fiets, wagen := idFor(t, s, "eten"), idFor(t, s, "fiets"), idFor(t, s, "wagen")
	general := idFor(t, s, "dutch-general")
	for i, id := range []int64{eten, fiets, wagen} {
		_, err := s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: id})
		check(t, err)
		_, err = s.pool.Exec(ctx, `UPDATE user_progress SET consecutive_lapses=$3 WHERE user_id=$1 AND word_id=$2`, a, id, []int{2, 4, 1}[i])
		check(t, err)
	}
	due, err := s.ReviewSession(ctx, a, nil)
	check(t, err)
	assertEmptyArray(t, due.Items)
	weak := applicationstudy.ReviewOptions{Mode: "weak"}
	full, err := s.Review(ctx, a, weak)
	check(t, err)
	if len(full.Items) != 2 || full.Items[0].Word.ID != fiets || full.Items[1].Word.Lemma != "eten" {
		t.Fatal(full)
	}
	short, err := s.Review(ctx, a, applicationstudy.ReviewOptions{Mode: "weak", Compact: true, Limit: 1})
	check(t, err)
	if len(short.Items) != 1 || short.Items[0].Word.ID != fiets || short.Items[0].Word.Lemma != "" || short.Items[0].Intervals != full.Items[0].Intervals {
		t.Fatal(short)
	}
	filtered, err := s.Review(ctx, a, applicationstudy.ReviewOptions{Mode: "weak", DeckID: &general})
	check(t, err)
	if len(filtered.Items) != 1 || filtered.Items[0].Word.ID != eten {
		t.Fatal(filtered)
	}
	other, err := s.Review(ctx, b, weak)
	check(t, err)
	assertEmptyArray(t, other.Items)
	for _, tc := range []struct {
		uid   int64
		deck  *int64
		total int
		first int64
	}{{a, nil, 2, fiets}, {a, &general, 1, eten}, {b, nil, 0, 0}} {
		list, err := s.ListWords(ctx, tc.uid, "weak", tc.deck, 1, 1)
		check(t, err)
		if list.Total != tc.total || len(list.Items) != min(1, tc.total) || (list.Total > 0 && list.Items[0].ID != tc.first) {
			t.Fatal(list)
		}
	}
	stats, err := s.Stats(ctx, a, 1)
	check(t, err)
	if stats.Totals.Weak != 2 {
		t.Fatal(stats.Totals)
	}
	in := applicationstudy.ReviewInput{UserID: a, WordID: eten, Rating: domainsrs.RatingGood}
	if _, err := s.SubmitReview(ctx, in); !errors.Is(err, domainstudy.ErrNotDue) {
		t.Fatal(err)
	}
	in.AllowEarly = true
	in.WordID = wagen
	if _, err := s.SubmitReview(ctx, in); !errors.Is(err, domainstudy.ErrNotDue) {
		t.Fatal(err)
	}
	in.WordID = eten
	review, err := s.SubmitReview(ctx, in)
	check(t, err)
	if review.Reps != 2 || review.AlreadyReviewed {
		t.Fatal(review)
	}
	full, err = s.Review(ctx, a, weak)
	check(t, err)
	if len(full.Items) != 1 || full.Items[0].Word.ID != fiets {
		t.Fatal(full)
	}
	now := s.now().AddDate(0, 2, 0)
	s.now = func() time.Time { return now }
	_, err = s.UpdateDeckSettings(ctx, a, general, domainstudy.DeckSettingsPatch{DailyReviewLimit: new(2)})
	check(t, err)
	for limit, want := range map[int]int{0: 2, 1: 1, 3: 2} {
		queue, err := s.Review(ctx, a, applicationstudy.ReviewOptions{Mode: "due", Limit: limit})
		check(t, err)
		if len(queue.Items) != want {
			t.Fatal(limit, len(queue.Items))
		}
	}
	for _, id := range []int64{eten, fiets} {
		_, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: id, Rating: domainsrs.RatingAgain})
		check(t, err)
	}
	queue, err := s.Review(ctx, a, applicationstudy.ReviewOptions{Limit: 1})
	check(t, err)
	if len(queue.Items) != 1 || queue.TodayReviewed != 2 || queue.Items[0].Word.ID == wagen {
		t.Fatal(queue)
	}
}

func TestSprintAndReviewTimeExactlyOnce(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	word := idFor(t, s, "eten")
	in := applicationstudy.SprintInput{UserID: a, OperationKey: " sprint ", Total: 5, Correct: 4, DurationMS: 1499}
	var results [8]applicationstudy.SprintResult
	concurrent(t, func(i int) error {
		var err error
		results[i], err = s.FinishSprint(ctx, in)
		return err
	})
	fresh := 0
	for _, r := range results {
		if !r.AlreadyRecorded {
			fresh++
		}
		if !r.Recorded || r.StudySeconds != 1 {
			t.Fatal(r)
		}
	}
	if fresh != 1 {
		t.Fatal(fresh)
	}
	for i := range 3 {
		conflict := in
		field := []*int{&conflict.Total, &conflict.Correct, &conflict.DurationMS}[i]
		*field--
		if _, err := s.FinishSprint(ctx, conflict); !errors.Is(err, domainstudy.ErrConflict) {
			t.Fatal(i, err)
		}
	}
	other := in
	other.UserID = b
	other.DurationMS = 1500
	r, err := s.FinishSprint(ctx, other)
	check(t, err)
	if r.AlreadyRecorded || r.StudySeconds != 2 {
		t.Fatal(r)
	}
	for range 2 {
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: word, DurationMS: new(2500), OperationKey: "graduate"})
		check(t, err)
	}
	_, err = s.pool.Exec(ctx, `UPDATE user_progress SET due_at=$3 WHERE user_id=$1 AND word_id=$2`, a, word, s.now())
	check(t, err)
	for i, rating := range []domainsrs.Rating{domainsrs.RatingAgain, domainsrs.RatingGood} {
		for range 2 {
			_, err = s.SubmitReview(ctx, applicationstudy.ReviewInput{UserID: a, WordID: word, Rating: rating, DurationMS: new(4499 + i), OperationKey: fmt.Sprint(i)})
			check(t, err)
		}
	}
	var logs []int32
	check(t, s.pool.QueryRow(ctx, `SELECT array_agg(duration_ms ORDER BY id) FROM review_logs WHERE user_id=$1 AND word_id=$2`, a, word).Scan(&logs))
	if !reflect.DeepEqual(logs, []int32{2500, 4499, 4500}) {
		t.Fatal(logs)
	}
	for uid, seconds := range map[int64]int{a: 13, b: 2} {
		stats, err := s.Stats(ctx, uid, 1)
		check(t, err)
		if stats.Totals.TodayStudySeconds != seconds || len(stats.Checkins) != 1 || stats.Checkins[0].StudySeconds != seconds ||
			(uid == a && (stats.Checkins[0].LearnedCount != 1 || stats.Checkins[0].ReviewedCount != 1)) {
			t.Fatal(stats)
		}
	}
	tomorrow := s.now().Add(time.Second)
	s.now = func() time.Time { return tomorrow }
	r, err = s.FinishSprint(ctx, in)
	check(t, err)
	stats, err := s.Stats(ctx, a, 1)
	check(t, err)
	if !r.AlreadyRecorded || stats.Totals.TodayStudySeconds != 0 || len(stats.Checkins) != 0 {
		t.Fatal(r, stats)
	}
}

func TestSpellingPracticeVisibility(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	deck, err := s.CreateDeck(ctx, a, domainstudy.CustomDeck{Name: "Spelling"})
	check(t, err)
	private := idFor(t, s, "fiets")
	_, err = s.SetDeckWord(ctx, a, deck.ID, private, new(""))
	check(t, err)
	for _, lemma := range []string{"eten", "leven"} {
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: idFor(t, s, lemma)})
		check(t, err)
	}
	_, err = s.pool.Exec(ctx, "UPDATE user_progress SET consecutive_lapses=2 WHERE user_id=$1 AND word_id=$2", a, idFor(t, s, "leven"))
	check(t, err)
	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, fmt.Sprintf(`CREATE TEMP VIEW deck_words AS
 SELECT * FROM deck_words WHERE word_id <> %d OR deck_id = %d;
 CREATE TEMP VIEW words AS SELECT id, lemma, syllables, article, pos, senses,
 CASE lemma WHEN 'leven' THEN '["levens"]'::jsonb ELSE 'null'::jsonb END AS variants,
 CASE lemma WHEN 'wagen' THEN NULL WHEN 'opbellen' THEN '' ELSE audio_word_url END AS audio_word_url
 FROM words WHERE lemma IN ('fiets','eten','leven','wagen','opbellen','uitspraak')`, private, deck.ID))
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	repo := NewCatalog(pool, "")
	for _, uid := range []int64{a, b} {
		items, err := repo.SpellingPractice(ctx, uid, 50)
		check(t, err)
		seen := map[string]bool{}
		for _, w := range items {
			if w.AudioWordURL == "" || w.Variants == nil || seen[w.Lemma] {
				t.Fatal(w)
			}
			seen[w.Lemma] = true
		}
		if seen["fiets"] != (uid == a) || seen["wagen"] || seen["opbellen"] || !seen["uitspraak"] || !seen["eten"] || !seen["leven"] {
			t.Fatal(uid, seen)
		}
		if uid == a && (items[0].Lemma != "leven" || items[1].Lemma != "eten" || !reflect.DeepEqual(items[0].Variants, []string{"levens"}) || len(items[1].Variants) != 0) {
			t.Fatal(items)
		}
	}
}

func TestVerbPracticeVisibility(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	deck, err := s.CreateDeck(ctx, a, domainstudy.CustomDeck{Name: "Verb"})
	check(t, err)
	private := idFor(t, s, "opbellen")
	_, err = s.SetDeckWord(ctx, a, deck.ID, private, new(""))
	check(t, err)
	for _, lemma := range []string{"eten", "leven"} {
		_, err = s.GraduateLearn(ctx, applicationstudy.GraduateInput{UserID: a, WordID: idFor(t, s, lemma)})
		check(t, err)
	}
	_, err = s.pool.Exec(ctx, "UPDATE user_progress SET consecutive_lapses=2 WHERE user_id=$1 AND word_id=$2", a, idFor(t, s, "leven"))
	check(t, err)
	cfg := s.pool.Config()
	cfg.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		_, err := conn.Exec(ctx, fmt.Sprintf(`CREATE TEMP VIEW deck_words AS
 SELECT * FROM deck_words WHERE word_id <> %d OR deck_id = %d;
 CREATE TEMP VIEW words AS SELECT id, lemma, syllables,is_reflexive,senses,audio_word_url,
 CASE lemma WHEN 'uitspraak' THEN '{"present_sg":"a","past_sg":"b","past_pl":"c"}'::jsonb
 WHEN 'eten' THEN conjugations - 'auxiliary'
 ELSE conjugations END AS conjugations
 FROM words WHERE lemma IN ('fiets','eten','leven','wagen','opbellen','uitspraak')`, private, deck.ID))
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	check(t, err)
	t.Cleanup(pool.Close)
	repo := NewCatalog(pool, "")
	for _, uid := range []int64{a, b} {
		items, err := repo.VerbPractice(ctx, uid, 50)
		check(t, err)
		seen := map[string]domainstudy.VerbPracticeWord{}
		for _, w := range items {
			seen[w.Lemma] = w
		}
		_, privateVisible := seen["opbellen"]
		if privateVisible != (uid == a) || seen["wagen"].EN != "to risk" || seen["eten"].Conjugations.Auxiliary != "hebben" || seen["leven"].WordID == 0 || seen["fiets"].WordID != 0 || seen["uitspraak"].WordID != 0 {
			t.Fatal(uid, items)
		}
		if uid == a {
			want := domainstudy.VerbConjugation{IsSeparable: true, Auxiliary: "hebben", PresentSG: "belt op", PastSG: "belde op", PastPL: "belden op", PastParticiple: "opgebeld"}
			if items[0].Lemma != "leven" || items[1].Lemma != "eten" || seen["opbellen"].Conjugations != want {
				t.Fatal(items)
			}
		}
	}
}

func TestNotesAndExamplesCursorPagination(t *testing.T) {
	s := testService(t)
	ctx, a, b := t.Context(), user(t, s), user(t, s)
	eten, fiets, wagen := idFor(t, s, "eten"), idFor(t, s, "fiets"), idFor(t, s, "wagen")
	orderedIDs := []int64{eten, fiets, wagen}
	slices.Sort(orderedIDs)
	for _, id := range orderedIDs {
		_, err := s.SetWordNote(ctx, a, id, fmt.Sprintf("note-%d", id))
		check(t, err)
	}
	_, err := s.SetWordNote(ctx, b, orderedIDs[1], "other")
	check(t, err)
	page1, total, err := s.ListWordNotesAfter(ctx, a, 0, 1)
	check(t, err)
	if total != 3 || len(page1) != 1 || page1[0].WordID != orderedIDs[0] {
		t.Fatal(page1, total)
	}
	// Deleting the first note before fetching page 2 does not skip later notes.
	_, err = s.SetWordNote(ctx, a, orderedIDs[0], "")
	check(t, err)
	page2, total, err := s.ListWordNotesAfter(ctx, a, page1[0].WordID, 1)
	check(t, err)
	if total != 2 || len(page2) != 1 || page2[0].WordID != orderedIDs[1] {
		t.Fatal(page2, total)
	}
	page3, _, err := s.ListWordNotesAfter(ctx, a, page2[0].WordID, 1)
	check(t, err)
	if len(page3) != 1 || page3[0].WordID != orderedIDs[2] {
		t.Fatal(page3)
	}
	if _, _, err := s.ListWordNotesAfter(ctx, a, -1, 10); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}

	var sentIDs []int64
	for i := range 3 {
		item, _, err := s.SaveFavoriteExample(ctx, a, domainstudy.FavoriteExampleInput{NL: fmt.Sprintf("Zin %d.", i), SourceType: "manual"})
		check(t, err)
		sentIDs = append(sentIDs, item.ID)
	}
	_, _, err = s.SaveFavoriteExample(ctx, b, domainstudy.FavoriteExampleInput{NL: "Other.", SourceType: "manual"})
	check(t, err)
	s1, total, err := s.ListFavoriteExamplesAfter(ctx, a, 0, 1)
	check(t, err)
	if total != 3 || len(s1) != 1 || s1[0].ID != sentIDs[0] {
		t.Fatal(s1, total)
	}
	check(t, s.DeleteFavoriteExample(ctx, a, sentIDs[0]))
	s2, total, err := s.ListFavoriteExamplesAfter(ctx, a, s1[0].ID, 1)
	check(t, err)
	if total != 2 || len(s2) != 1 || s2[0].ID != sentIDs[1] {
		t.Fatal(s2, total)
	}
	s3, _, err := s.ListFavoriteExamplesAfter(ctx, a, s2[0].ID, 1)
	check(t, err)
	if len(s3) != 1 || s3[0].ID != sentIDs[2] {
		t.Fatal(s3)
	}
	if _, _, err := s.ListFavoriteExamplesAfter(ctx, a, -1, 10); !errors.Is(err, domainstudy.ErrInvalidInput) {
		t.Fatal(err)
	}
}
