package applicationstudy

import (
	"context"
	"time"

	"thoth/backend/internal/domain/study"
)

func (s *Service) RecordPracticeAttempt(ctx context.Context, uid int64, in domainstudy.PracticeAttemptInput, operationKey string) (domainstudy.PracticeAttemptResult, error) {
	in.OperationKey = operationKey
	in, err := domainstudy.NormalizePracticeAttemptInput(in)
	if err != nil {
		return domainstudy.PracticeAttemptResult{}, err
	}
	return s.progress.RecordPracticeAttempt(ctx, uid, in, s.now().UTC().Truncate(time.Microsecond))
}

func (s *Service) ListActiveMistakes(ctx context.Context, uid int64, limit int) (domainstudy.MistakeListResult, error) {
	if limit == 0 {
		limit = 10
	}
	if limit < 1 || limit > 50 {
		return domainstudy.MistakeListResult{}, domainstudy.ErrInvalidInput
	}
	return s.progress.ListActiveMistakes(ctx, uid, limit)
}

func (s *Service) DismissMistake(ctx context.Context, uid, targetID int64, skill string) (domainstudy.DismissMistakeResult, error) {
	if targetID <= 0 || !domainstudy.ValidPracticeSkill(skill) {
		return domainstudy.DismissMistakeResult{}, domainstudy.ErrInvalidInput
	}
	return s.progress.DismissMistake(ctx, uid, targetID, skill, s.now().UTC().Truncate(time.Microsecond))
}

func (s *Service) ListClozePractice(ctx context.Context, uid int64, query domainstudy.ClozeQuery) ([]domainstudy.ClozeItem, error) {
	query, err := domainstudy.ValidateClozeQuery(query)
	if err != nil {
		return nil, err
	}
	return s.progress.ListClozeItems(ctx, uid, query)
}
