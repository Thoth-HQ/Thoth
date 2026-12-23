package applicationstudy

import (
	"context"
	"errors"
	"testing"
	"time"

	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

type progressStub struct {
	domainstudy.ProgressRepository
	op        domainstudy.Operation
	rating    domainsrs.Rating
	hadErrors bool
	today     domainstudy.Checkin
	caps      [][2]int
	queue     domainstudy.ReviewQueueQuery
}

func (p *progressStub) GraduateLearn(_ context.Context, op domainstudy.Operation, hadErrors bool, _ *domainsrs.Engine) (domainstudy.GraduateResult, error) {
	p.op, p.hadErrors = op, hadErrors
	return domainstudy.GraduateResult{WordID: op.WordID}, nil
}

func (p *progressStub) SubmitReview(_ context.Context, op domainstudy.Operation, rating domainsrs.Rating, _ *domainsrs.Engine) (domainstudy.ReviewResult, error) {
	p.op, p.rating = op, rating
	return domainstudy.ReviewResult{WordID: op.WordID}, nil
}

func TestWriteInputs(t *testing.T) {
	loc, err := time.LoadLocation("Europe/Amsterdam")
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 3, 29, 0, 1, 0, 123456789, loc)
	calls := 0
	p := &progressStub{}
	s := NewWithClock(nil, p, domainsrs.New(), loc, func() time.Time { calls++; return clock })
	g, err := s.GraduateLearn(t.Context(), GraduateInput{UserID: 11, WordID: 7, HadErrors: true, OperationKey: " graduate "})
	want := domainstudy.Operation{UserID: 11, WordID: 7, OperationKey: "graduate", OccurredAt: clock.UTC().Truncate(time.Microsecond), Day: domainstudy.LocalDay(clock, loc)}
	if err != nil || calls != 1 || p.op != want || !p.hadErrors || g.WordID != 7 {
		t.Fatal(g, p.op, err)
	}
	at := clock.Add(-time.Hour)
	r, err := s.SubmitReview(t.Context(), ReviewInput{UserID: 12, WordID: 8, Rating: domainsrs.RatingAgain, OccurredAt: at, OperationKey: " review "})
	want = domainstudy.Operation{UserID: 12, WordID: 8, OperationKey: "review", OccurredAt: at.UTC().Truncate(time.Microsecond), Day: domainstudy.LocalDay(at, loc)}
	if err != nil || calls != 1 || p.op != want || p.rating != domainsrs.RatingAgain || r.WordID != 8 {
		t.Fatal(r, p.op, err)
	}
}

func TestRejectInvalidWritesBeforePersistence(t *testing.T) {
	s := New(nil, nil, domainsrs.New(), time.UTC)
	ctx := t.Context()
	_, graduate := s.GraduateLearn(ctx, GraduateInput{OperationKey: "a\nb"})
	_, review := s.SubmitReview(ctx, ReviewInput{OperationKey: "a\nb", Rating: domainsrs.RatingGood})
	_, rating := s.SubmitReview(ctx, ReviewInput{Rating: "easy"})
	_, flags := s.UpdateWordFlags(ctx, 1, 1, domainstudy.WordFlagsPatch{})
	_, settings := s.UpdateDeckSettings(ctx, 1, 1, domainstudy.DeckSettingsPatch{})
	for _, err := range []error{graduate, review, rating, flags, settings} {
		if !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
}

func (p *progressStub) EnsureActiveDeck(context.Context, int64) (domainstudy.ActiveDeck, error) {
	return domainstudy.ActiveDeck{ID: 1, DailyNewLimit: 1, DailyReviewLimit: 3}, nil
}

func (p *progressStub) Today(context.Context, int64, string) (domainstudy.Checkin, error) {
	return p.today, nil
}

func (p *progressStub) StreakDays(context.Context, int64, string) (int, error) {
	return 2, nil
}

func (p *progressStub) CountHomeBounded(_ context.Context, _, _ int64, _ time.Time, learn, review int) (int, int, error) {
	p.caps = append(p.caps, [2]int{learn, review})
	return learn, review, nil
}

func (p *progressStub) ReviewQueue(_ context.Context, q domainstudy.ReviewQueueQuery) ([]domainstudy.ReviewCandidate, error) {
	p.queue = q
	return nil, nil
}

func TestExhaustedQuotas(t *testing.T) {
	p := &progressStub{today: domainstudy.Checkin{LearnedCount: 2, ReviewedCount: 3}}
	s := New(nil, p, domainsrs.New(), time.UTC)
	ctx := t.Context()
	h, err := s.Home(ctx, 5)
	if err != nil || len(p.caps) != 0 || !h.CheckedInToday || h.StreakDays != 2 || h.LearnRemaining != 0 || h.ReviewDue != 0 {
		t.Fatal(h, err)
	}
	learn, err := s.LearnSession(ctx, 5)
	if err != nil || learn.Items == nil || len(learn.Items) != 0 {
		t.Fatal(learn, err)
	}
	review, err := s.ReviewSession(ctx, 5, nil)
	if err != nil || review.Items == nil || len(review.Items) != 0 || p.queue.UserID != 5 || p.queue.Remaining != 0 || p.queue.DailyReviewLimit != 3 {
		t.Fatal(review, p.queue, err)
	}
	p.today.ReviewedCount = 1
	h, err = s.Home(ctx, 5)
	if err != nil || len(p.caps) != 1 || p.caps[0] != [2]int{0, 2} || h.ReviewDue != 2 {
		t.Fatal(h, p.caps, err)
	}
}

type catalogStub struct {
	domainstudy.CatalogRepository
	remaining int
}

func (c *catalogStub) NewDeckWords(_ context.Context, _, _ int64, remaining int) ([]domainstudy.LearnQuestion, error) {
	c.remaining = remaining
	return []domainstudy.LearnQuestion{{Word: domainstudy.Word{ID: 3, POS: "verb"}, EN: "to work", Excluded: []string{"arbeiden"}}}, nil
}

func (c *catalogStub) Distractors(context.Context, int64, int64) ([]domainstudy.Candidate, error) {
	return []domainstudy.Candidate{{Choice: domainstudy.Choice{WordID: 4, POS: "verb", EN: "to labour"}, Lemma: "arbeiden", SameDeck: true}}, nil
}

func TestLearnSessionChoices(t *testing.T) {
	catalog := &catalogStub{}
	s := New(catalog, &progressStub{}, domainsrs.New(), time.UTC)
	result, err := s.LearnSession(t.Context(), 1)
	if err != nil || catalog.remaining != 1 || len(result.Items) != 1 || len(result.Items[0].Choices) != 1 ||
		result.Items[0].Choices[0] != (domainstudy.Choice{WordID: 3, POS: "verb", EN: "to work"}) {
		t.Fatal(result, err)
	}
}

type progressPages struct {
	*progressStub
	items       []domainstudy.ProgressItem
	user, since int64
	limit       int
}

func (p *progressPages) PullProgress(_ context.Context, user, since int64, limit int) ([]domainstudy.ProgressItem, error) {
	p.user, p.since, p.limit = user, since, limit
	return p.items, nil
}

func TestProgressCursor(t *testing.T) {
	at := time.Now().UTC()
	p := &progressPages{items: []domainstudy.ProgressItem{{SyncSeq: 5}, {SyncSeq: 9}}}
	s := NewWithClock(nil, p, nil, time.UTC, func() time.Time { return at })
	page, err := s.PullProgress(t.Context(), 42, 3, 1)
	if err != nil || !page.HasMore || page.NextSeq != 5 || len(page.Items) != 1 || page.ServerTime != at || p.limit != 2 || p.user != 42 || p.since != 3 {
		t.Fatal(page, err)
	}
	p.items = nil
	page, err = s.PullProgress(t.Context(), 42, 9, 500)
	if err != nil || page.HasMore || page.NextSeq != 9 || len(page.Items) != 0 || p.limit != 501 {
		t.Fatal(page, err)
	}
}

type restrictedCatalog struct{ domainstudy.CatalogRepository }

func (restrictedCatalog) DeckAccessible(_ context.Context, userID, deckID int64) (bool, error) {
	return userID == 10 && deckID == 9, nil
}

func TestDeckScopeAndValidation(t *testing.T) {
	ctx := t.Context()
	p := &progressStub{}
	s := New(restrictedCatalog{}, p, domainsrs.New(), time.UTC)
	id := int64(9)
	_, session := s.ReviewSession(ctx, 11, &id)
	_, queue := s.ReviewQueue(ctx, 11, &id)
	_, words := s.ListWords(ctx, 11, "learned", &id, 1, 10)
	for _, err := range []error{session, queue, words} {
		if !errors.Is(err, domainstudy.ErrNotFound) {
			t.Fatal(err)
		}
	}
	if _, err := s.ReviewQueue(ctx, 10, &id); err != nil || !p.queue.Compact || p.queue.UserID != 10 || *p.queue.DeckID != id {
		t.Fatal(p.queue, err)
	}
	_, deck := s.CreateDeck(ctx, 10, domainstudy.CustomDeck{})
	_, word := s.SetDeckWord(ctx, 10, 9, 0, new(""))
	_, pack := s.DeckPack(ctx, 10, 0, nil)
	_, pull := s.PullProgress(ctx, 10, -1, 500)
	for _, err := range []error{deck, word, pack, pull, s.DeleteDeck(ctx, 10, -1), s.RemoveFromShelf(ctx, 10, 0)} {
		if !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
}

func (p *progressStub) Preferences(context.Context, int64) (domainstudy.Preferences, error) {
	return domainstudy.Preferences{AutoPlay: "off"}, nil
}

func TestBoosterValidationBeforePersistence(t *testing.T) {
	s := New(nil, nil, domainsrs.New(), time.UTC)
	ctx := t.Context()
	_, prefs := s.UpdatePreferences(ctx, 1, domainstudy.PreferencesPatch{})
	_, note := s.SetWordNote(ctx, 1, 1, "\x00")
	_, missing := s.WordNote(ctx, 1, 0)
	_, _, notes := s.ListWordNotes(ctx, 1, 1, 101)
	_, _, examples := s.ListFavoriteExamples(ctx, 1, -1, 20)
	_, _, example := s.SaveFavoriteExample(ctx, 1, domainstudy.FavoriteExampleInput{})
	_, article := s.ArticlePractice(ctx, 1, 61)
	_, key := s.FinishSprint(ctx, SprintInput{UserID: 1, OperationKey: " "})
	_, score := s.FinishSprint(ctx, SprintInput{UserID: 1, OperationKey: "key", Total: 1, Correct: 2})
	_, session := s.Review(ctx, 1, ReviewOptions{Mode: "bad"})
	_, queue := s.Review(ctx, 1, ReviewOptions{Limit: 301, Compact: true})
	_, learn := s.GraduateLearn(ctx, GraduateInput{DurationMS: new(-1)})
	_, review := s.SubmitReview(ctx, ReviewInput{Rating: domainsrs.RatingGood, DurationMS: new(600001)})
	for _, err := range []error{prefs, note, missing, notes, examples, example, article, key, score, session, queue, learn, review, s.DeleteFavoriteExample(ctx, 1, 0)} {
		if !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
}

func TestReviewOptionsAndTiming(t *testing.T) {
	p := &progressStub{today: domainstudy.Checkin{ReviewedCount: 2}}
	s := New(restrictedCatalog{}, p, domainsrs.New(), time.UTC)
	ctx := t.Context()
	for _, tc := range []struct {
		mode        string
		limit, want int
	}{{"weak", 0, 3}, {"weak", 50, 50}, {"due", 2, 2}, {"due", 0, 0}} {
		_, err := s.Review(ctx, 10, ReviewOptions{DeckID: new(int64(9)), Mode: tc.mode, Limit: tc.limit, Compact: true})
		if err != nil || p.queue.Mode != tc.mode || p.queue.Limit != tc.want || p.queue.Remaining != 1 || !p.queue.Compact {
			t.Fatal(p.queue, err)
		}
	}
	_, err := s.GraduateLearn(ctx, GraduateInput{UserID: 10, WordID: 7, DurationMS: new(1500)})
	if err != nil || p.op.StudySeconds != 2 || *p.op.DurationMS != 1500 {
		t.Fatal(p.op, err)
	}
	_, err = s.SubmitReview(ctx, ReviewInput{UserID: 10, WordID: 7, Rating: domainsrs.RatingGood, AllowEarly: true, DurationMS: new(499)})
	if err != nil || p.op.StudySeconds != 0 || *p.op.DurationMS != 499 || !p.op.AllowEarly {
		t.Fatal(p.op, err)
	}
}

func (c *catalogStub) VerbPractice(_ context.Context, uid int64, limit int) ([]domainstudy.VerbPracticeWord, error) {
	return []domainstudy.VerbPracticeWord{{WordID: uid, Lemma: "eten"}}, nil
}

func TestVerbPracticeLimits(t *testing.T) {
	s := New(&catalogStub{}, nil, domainsrs.New(), time.UTC)
	for _, limit := range []int{0, 51} {
		if _, err := s.VerbPractice(t.Context(), 7, limit); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatalf("limit %d: %v", limit, err)
		}
	}
	for _, limit := range []int{1, 15, 50} {
		items, err := s.VerbPractice(t.Context(), 7, limit)
		if err != nil || len(items) != 1 || items[0].WordID != 7 {
			t.Fatal(limit, items, err)
		}
	}
}

func (c *catalogStub) SpellingPractice(_ context.Context, uid int64, limit int) ([]domainstudy.SpellingPracticeWord, error) {
	return []domainstudy.SpellingPracticeWord{{WordID: uid, Lemma: "eten"}}, nil
}

func TestSpellingPracticeLimits(t *testing.T) {
	s := New(&catalogStub{}, nil, domainsrs.New(), time.UTC)
	for _, limit := range []int{0, 51} {
		if _, err := s.SpellingPractice(t.Context(), 7, limit); !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatalf("limit %d: %v", limit, err)
		}
	}
	for _, limit := range []int{1, 15, 50} {
		items, err := s.SpellingPractice(t.Context(), 7, limit)
		if err != nil || len(items) != 1 || items[0].WordID != 7 {
			t.Fatal(limit, items, err)
		}
	}
}
