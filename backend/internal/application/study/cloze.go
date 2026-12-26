package applicationstudy

import (
	"context"

	"thoth/backend/internal/domain/study"
)

func (s *Service) ListClozePractice(ctx context.Context, uid int64, query domainstudy.ClozeQuery) ([]domainstudy.ClozeItem, error) {
	query, err := domainstudy.ValidateClozeQuery(query)
	if err != nil {
		return nil, err
	}
	return s.progress.ListClozeItems(ctx, uid, query)
}
