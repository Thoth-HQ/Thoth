package applicationstudy

import (
	"context"
	"errors"
	"testing"
	"time"

	"thoth/backend/internal/domain/study"
)

type practiceStub struct {
	domainstudy.ProgressRepository
	userID  int64
	attempt domainstudy.PracticeAttemptInput
	at      time.Time
	limit   int
	query   domainstudy.ClozeQuery
}

func (p *practiceStub) RecordPracticeAttempt(_ context.Context, uid int64, in domainstudy.PracticeAttemptInput, at time.Time) (domainstudy.PracticeAttemptResult, error) {
	p.userID, p.at, p.attempt = uid, at, in
	return domainstudy.PracticeAttemptResult{Recorded: true}, nil
}

func (p *practiceStub) ListActiveMistakes(_ context.Context, uid int64, limit int) (domainstudy.MistakeListResult, error) {
	p.userID, p.limit = uid, limit
	return domainstudy.MistakeListResult{}, nil
}

func (p *practiceStub) ListClozeItems(_ context.Context, uid int64, q domainstudy.ClozeQuery) ([]domainstudy.ClozeItem, error) {
	p.userID, p.query = uid, q
	return nil, nil
}

func (p *practiceStub) DismissMistake(_ context.Context, uid, id int64, skill string, at time.Time) (domainstudy.DismissMistakeResult, error) {
	p.userID, p.at = uid, at
	return domainstudy.DismissMistakeResult{TargetID: id, Skill: skill, State: "dismissed"}, nil
}

func TestPracticeInputs(t *testing.T) {
	ctx := t.Context()
	p := &practiceStub{}
	now := time.Now()
	s := NewWithClock(nil, p, nil, time.UTC, func() time.Time { return now })
	in := domainstudy.PracticeAttemptInput{TargetKind: "grammar", TargetKey: " grammar:v2 ", Skill: "word_order", ExerciseType: "token_order", PromptHash: "p", OperationKey: "body"}
	got, err := s.RecordPracticeAttempt(ctx, 7, in, " key ")
	if err != nil || !got.Recorded || p.userID != 7 || p.at != now.UTC().Truncate(time.Microsecond) || p.attempt.OperationKey != "key" || p.attempt.TargetKey != "grammar:v2" {
		t.Fatal(p, err)
	}
	if _, err = s.ListActiveMistakes(ctx, 8, 0); err != nil || p.userID != 8 || p.limit != 10 {
		t.Fatal(p, err)
	}
	if _, err = s.ListClozePractice(ctx, 9, domainstudy.ClozeQuery{}); err != nil || p.userID != 9 || p.query.Source != "all" || p.query.Limit != 10 {
		t.Fatal(p, err)
	}
	now = now.Add(time.Hour)
	dismissed, err := s.DismissMistake(ctx, 10, 3, "article")
	if err != nil || p.userID != 10 || p.at != now.UTC().Truncate(time.Microsecond) || dismissed.TargetID != 3 || dismissed.Skill != "article" {
		t.Fatal(p, dismissed, err)
	}
	s = New(nil, nil, nil, time.UTC)
	_, key := s.RecordPracticeAttempt(ctx, 1, in, " ")
	_, limit := s.ListActiveMistakes(ctx, 1, 51)
	_, id := s.DismissMistake(ctx, 1, 0, "article")
	_, skill := s.DismissMistake(ctx, 1, 1, "other")
	_, source := s.ListClozePractice(ctx, 1, domainstudy.ClozeQuery{Source: "other"})
	for _, err := range []error{key, limit, id, skill, source} {
		if !errors.Is(err, domainstudy.ErrInvalidInput) {
			t.Fatal(err)
		}
	}
}
