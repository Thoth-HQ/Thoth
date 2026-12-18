package applicationstudy

import (
	"context"
	"time"

	"thoth/backend/internal/domain/study"
)

type ExportResult struct {
	ExportedAt time.Time
	Scope      string
	domainstudy.ExportSnapshot
}

func (s *Service) Export(ctx context.Context, userID int64, rawScope string) (ExportResult, error) {
	scope, err := domainstudy.NormalizeExportScope(rawScope)
	if err != nil {
		return ExportResult{}, err
	}
	result := ExportResult{Scope: scope, ExportedAt: s.now().UTC()}
	result.ExportSnapshot, err = s.progress.ExportSnapshot(ctx, userID, scope)
	return result, err
}
