package applicationstudy

import (
	"context"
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
		if err != domainstudy.ErrInvalidInput {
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

func (c *catalogStub) Distractors(context.Context, int64) ([]domainstudy.Candidate, error) {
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
