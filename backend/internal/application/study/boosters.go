package applicationstudy

import (
	"context"
	"time"

	"thoth/backend/internal/domain/study"
)

func (s *Service) Preferences(ctx context.Context, uid int64) (domainstudy.Preferences, error) {
	return s.progress.Preferences(ctx, uid)
}

func (s *Service) UpdatePreferences(ctx context.Context, uid int64, patch domainstudy.PreferencesPatch) (domainstudy.Preferences, error) {
	if err := domainstudy.ValidatePreferencesPatch(patch); err != nil {
		return domainstudy.Preferences{}, err
	}
	return s.progress.UpdatePreferences(ctx, uid, patch)
}

func (s *Service) WordNote(ctx context.Context, uid, wordID int64) (domainstudy.WordNote, error) {
	if wordID <= 0 {
		return domainstudy.WordNote{}, domainstudy.ErrInvalidInput
	}
	return s.progress.WordNote(ctx, uid, wordID)
}

func (s *Service) SetWordNote(ctx context.Context, uid, wordID int64, raw string) (domainstudy.WordNote, error) {
	note, err := domainstudy.NormalizeWordNote(raw)
	if err != nil || wordID <= 0 {
		return domainstudy.WordNote{}, domainstudy.ErrInvalidInput
	}
	return s.progress.SetWordNote(ctx, uid, wordID, note)
}

func (s *Service) ListWordNotes(ctx context.Context, uid int64, page, limit int) ([]domainstudy.WordNoteItem, int, error) {
	if err := domainstudy.ValidatePage(page, limit); err != nil {
		return nil, 0, err
	}
	return s.progress.ListWordNotes(ctx, uid, page, limit)
}

func (s *Service) ListWordNotesAfter(ctx context.Context, uid, afterID int64, limit int) ([]domainstudy.WordNoteItem, int, error) {
	if afterID < 0 {
		return nil, 0, domainstudy.ErrInvalidInput
	}
	if err := domainstudy.ValidatePage(1, limit); err != nil {
		return nil, 0, err
	}
	return s.progress.ListWordNotesAfter(ctx, uid, afterID, limit)
}

func (s *Service) ListFavoriteExamples(ctx context.Context, uid int64, page, limit int) ([]domainstudy.FavoriteExample, int, error) {
	if err := domainstudy.ValidatePage(page, limit); err != nil {
		return nil, 0, err
	}
	return s.progress.ListFavoriteExamples(ctx, uid, page, limit)
}

func (s *Service) ListFavoriteExamplesAfter(ctx context.Context, uid, afterID int64, limit int) ([]domainstudy.FavoriteExample, int, error) {
	if afterID < 0 {
		return nil, 0, domainstudy.ErrInvalidInput
	}
	if err := domainstudy.ValidatePage(1, limit); err != nil {
		return nil, 0, err
	}
	return s.progress.ListFavoriteExamplesAfter(ctx, uid, afterID, limit)
}

func (s *Service) SaveFavoriteExample(ctx context.Context, uid int64, in domainstudy.FavoriteExampleInput) (domainstudy.FavoriteExample, bool, error) {
	in, err := domainstudy.NormalizeFavoriteExample(in)
	if err != nil {
		return domainstudy.FavoriteExample{}, false, err
	}
	return s.progress.SaveFavoriteExample(ctx, uid, in)
}

func (s *Service) DeleteFavoriteExample(ctx context.Context, uid, id int64) error {
	if id <= 0 {
		return domainstudy.ErrInvalidInput
	}
	return s.progress.DeleteFavoriteExample(ctx, uid, id)
}

func (s *Service) VerbPractice(ctx context.Context, uid int64, limit int) ([]domainstudy.VerbPracticeWord, error) {
	if limit < 1 || limit > 50 {
		return nil, domainstudy.ErrInvalidInput
	}
	return s.catalog.VerbPractice(ctx, uid, limit)
}

func (s *Service) SpellingPractice(ctx context.Context, uid int64, limit int) ([]domainstudy.SpellingPracticeWord, error) {
	if limit < 1 || limit > 50 {
		return nil, domainstudy.ErrInvalidInput
	}
	return s.catalog.SpellingPractice(ctx, uid, limit)
}

func (s *Service) ArticlePractice(ctx context.Context, uid int64, limit int) ([]domainstudy.ArticlePracticeWord, error) {
	if limit < 1 || limit > 60 {
		return nil, domainstudy.ErrInvalidInput
	}
	return s.catalog.ArticlePractice(ctx, uid, limit)
}

type SprintInput struct {
	UserID                     int64
	Total, Correct, DurationMS int
	OccurredAt                 time.Time
	OperationKey               string
}

type SprintResult struct {
	Recorded        bool
	StudySeconds    int
	AlreadyRecorded bool
}

func (s *Service) FinishSprint(ctx context.Context, in SprintInput) (SprintResult, error) {
	if err := domainstudy.ValidateSprintFinish(in.Total, in.Correct, in.DurationMS); err != nil {
		return SprintResult{}, err
	}
	op, err := s.operation(in.UserID, 0, in.OccurredAt, in.OperationKey, &in.DurationMS)
	if err != nil || op.OperationKey == "" {
		return SprintResult{}, domainstudy.ErrInvalidInput
	}
	replay, err := s.progress.FinishSprint(ctx, op, in.Total, in.Correct)
	if err != nil {
		return SprintResult{}, err
	}
	return SprintResult{Recorded: true, StudySeconds: op.StudySeconds, AlreadyRecorded: replay}, nil
}
