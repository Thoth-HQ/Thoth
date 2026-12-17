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

func (p *exportSpy) ExportWords(_ context.Context, _ int64, scope string) ([]domainstudy.ExportWord, error) {
	p.calls += scope
	return nil, nil
}
func (p *exportSpy) ExportNotes(context.Context, int64) ([]domainstudy.ExportNote, error) {
	p.calls += "notes"
	return nil, nil
}
func (p *exportSpy) ExportSentences(context.Context, int64) ([]domainstudy.ExportSentence, error) {
	p.calls += "sentences"
	return nil, nil
}

func TestExportQueries(t *testing.T) {
	for scope, want := range map[string]string{"": "allnotessentences", "all": "allnotessentences", "favorites": "favorites", "learned": "learned", "weak": "weak", "mastered": "mastered", "notes": "notes", "sentences": "sentences", "bad": ""} {
		p := &exportSpy{}
		s := New(nil, p, nil, time.UTC)
		_, err := s.Export(t.Context(), 1, scope)
		if (err != nil) != (scope == "bad") || p.calls != want {
			t.Fatal(scope, p.calls, err)
		}
	}
}
