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
	userID int64
	query  domainstudy.ClozeQuery
}

func (p *practiceStub) ListClozeItems(_ context.Context, uid int64, q domainstudy.ClozeQuery) ([]domainstudy.ClozeItem, error) {
	p.userID, p.query = uid, q
	return nil, nil
}

func TestClozeInputs(t *testing.T) {
	ctx := t.Context()
	p := &practiceStub{}
	s := New(nil, p, nil, time.UTC)
	if _, err := s.ListClozePractice(ctx, 9, domainstudy.ClozeQuery{}); err != nil || p.userID != 9 || p.query.Source != "all" || p.query.Limit != 10 {
		t.Fatal(p, err)
	}
	_, source := s.ListClozePractice(ctx, 1, domainstudy.ClozeQuery{Source: "other"})
	if !errors.Is(source, domainstudy.ErrInvalidInput) {
		t.Fatal(source)
	}
}
