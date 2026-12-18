package applicationstudy

import (
	"context"
	"testing"
	"time"

	"thoth/backend/internal/domain/study"
)

type exportSpy struct {
	domainstudy.ProgressRepository
	calls string
}

func (p *exportSpy) ExportSnapshot(_ context.Context, _ int64, scope string) (domainstudy.ExportSnapshot, error) {
	p.calls += scope
	return domainstudy.ExportSnapshot{Truncated: true}, nil
}

func TestExportQueries(t *testing.T) {
	for scope, want := range map[string]string{"": "all", "all": "all", "favorites": "favorites", "learned": "learned", "weak": "weak", "mastered": "mastered", "notes": "notes", "sentences": "sentences", "bad": ""} {
		p := &exportSpy{}
		s := New(nil, p, nil, time.UTC)
		result, err := s.Export(t.Context(), 1, scope)
		if (err != nil) != (scope == "bad") || p.calls != want || (err == nil && !result.Truncated) {
			t.Fatal(scope, p.calls, err)
		}
	}
}
