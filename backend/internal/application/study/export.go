package applicationstudy

import (
	"context"
	"time"

	"thoth/backend/internal/domain/study"
)

type ExportResult struct {
	ExportedAt time.Time
	Scope      string
	Words      []domainstudy.ExportWord
	Notes      []domainstudy.ExportNote
	Sentences  []domainstudy.ExportSentence
}

func (s *Service) Export(ctx context.Context, userID int64, rawScope string) (ExportResult, error) {
	scope, err := domainstudy.NormalizeExportScope(rawScope)
	if err != nil {
		return ExportResult{}, err
	}
	result := ExportResult{Scope: scope, ExportedAt: s.now().UTC()}
	if scope != "notes" && scope != "sentences" {
		result.Words, err = s.progress.ExportWords(ctx, userID, scope)
		if err != nil {
			return ExportResult{}, err
		}
	}
	if scope == "all" || scope == "notes" {
		result.Notes, err = s.progress.ExportNotes(ctx, userID)
		if err != nil {
			return ExportResult{}, err
		}
	}
	if scope == "all" || scope == "sentences" {
		result.Sentences, err = s.progress.ExportSentences(ctx, userID)
		if err != nil {
			return ExportResult{}, err
		}
	}
	return result, nil
}
