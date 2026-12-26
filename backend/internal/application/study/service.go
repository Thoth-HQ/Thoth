package applicationstudy

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

type Service struct {
	catalog  domainstudy.CatalogRepository
	progress domainstudy.ProgressRepository
	engine   *domainsrs.Engine
	loc      *time.Location
	now      func() time.Time
}

func New(catalog domainstudy.CatalogRepository, progress domainstudy.ProgressRepository, engine *domainsrs.Engine, loc *time.Location) *Service {
	return NewWithClock(catalog, progress, engine, loc, time.Now)
}

func NewWithClock(catalog domainstudy.CatalogRepository, progress domainstudy.ProgressRepository, engine *domainsrs.Engine, loc *time.Location, now func() time.Time) *Service {
	return &Service{catalog: catalog, progress: progress, engine: engine, loc: loc, now: now}
}

func (s *Service) Home(ctx context.Context, userID int64) (domainstudy.HomeSummary, error) {
	var h domainstudy.HomeSummary
	deck, err := s.progress.EnsureActiveDeck(ctx, userID)
	if err != nil {
		return h, err
	}
	h.ActiveDeck = deck
	h.Preferences, err = s.progress.Preferences(ctx, userID)
	if err != nil {
		return h, err
	}
	now := s.now()
	day := domainstudy.LocalDay(now, s.loc)
	today, err := s.progress.Today(ctx, userID, day.Date)
	if err != nil {
		return h, err
	}
	h.TodayLearned, h.TodayReviewed = today.LearnedCount, today.ReviewedCount
	h.CheckedInToday = h.TodayLearned+h.TodayReviewed > 0
	h.StreakDays, err = s.progress.StreakDays(ctx, userID, day.Date)
	if err != nil {
		return h, err
	}
	learnCap := max(0, deck.DailyNewLimit-h.TodayLearned)
	h.LearnRemaining, h.ReviewDue, err = s.progress.CountHomeBounded(ctx, userID, deck.ID, now, learnCap)
	if err != nil {
		return h, err
	}
	slog.DebugContext(ctx, "home summary computed", "deck_id", deck.ID, "today_learned", h.TodayLearned, "today_reviewed", h.TodayReviewed,
		"learn_remaining", h.LearnRemaining, "review_due", h.ReviewDue, "streak_days", h.StreakDays)
	return h, nil
}

func (s *Service) ListDecks(ctx context.Context, userID int64) ([]domainstudy.DeckSummary, error) {
	if _, err := s.progress.EnsureActiveDeck(ctx, userID); err != nil {
		if errors.Is(err, domainstudy.ErrNotFound) {
			return []domainstudy.DeckSummary{}, nil
		}
		return nil, err
	}
	decks, err := s.catalog.ListDecks(ctx, userID)
	if decks == nil && err == nil {
		decks = []domainstudy.DeckSummary{}
	}
	return decks, err
}

func (s *Service) UpdateDeckSettings(ctx context.Context, userID, deckID int64, patch domainstudy.DeckSettingsPatch) (domainstudy.DeckSummary, error) {
	if err := domainstudy.ValidateDeckSettingsPatch(patch); err != nil {
		return domainstudy.DeckSummary{}, err
	}
	return s.progress.UpdateDeckSettings(ctx, userID, deckID, patch)
}

func (s *Service) LearnSession(ctx context.Context, userID int64) (LearnSessionResult, error) {
	result := LearnSessionResult{Items: []LearnItem{}}
	deck, err := s.progress.EnsureActiveDeck(ctx, userID)
	if err != nil {
		return result, err
	}
	result.Deck = deck
	result.HideArticleBeforeAnswer = deck.HideArticleBeforeAnswer
	result.DailyNewLimit = deck.DailyNewLimit
	day := domainstudy.LocalDay(s.now(), s.loc)
	today, err := s.progress.Today(ctx, userID, day.Date)
	if err != nil {
		return result, err
	}
	result.TodayLearned = today.LearnedCount
	defer func() {
		if err == nil {
			slog.DebugContext(ctx, "learn session built", "deck_id", deck.ID, "today_learned", result.TodayLearned, "daily_new_limit", deck.DailyNewLimit, "items_count", len(result.Items))
		}
	}()
	remaining := deck.DailyNewLimit - result.TodayLearned
	if remaining <= 0 {
		return result, nil
	}
	questions, err := s.catalog.NewDeckWords(ctx, userID, deck.ID, remaining)
	if err != nil || len(questions) == 0 {
		return result, err
	}
	pool, err := s.catalog.Distractors(ctx, userID, deck.ID, false)
	if err != nil {
		return result, err
	}
	exhaustive := false
	for _, q := range questions {
		answer := domainstudy.Choice{WordID: q.ID, POS: q.POS, EN: q.EN, ZH: q.ZH}
		choices := domainstudy.SelectChoices(answer, q.Excluded, pool)
		if len(choices) < 4 && !exhaustive {
			pool, err = s.catalog.Distractors(ctx, userID, deck.ID, true)
			if err != nil {
				return result, err
			}
			exhaustive = true
			choices = domainstudy.SelectChoices(answer, q.Excluded, pool)
		}
		result.Items = append(result.Items, LearnItem{Word: q.Word, Choices: choices})
	}
	return result, nil
}

func (s *Service) operation(userID, wordID int64, at time.Time, rawKey string, ms *int) (domainstudy.Operation, error) {
	key, err := domainstudy.ValidateIdempotencyKey(rawKey)
	if err != nil {
		return domainstudy.Operation{}, err
	}
	duration, seconds, err := domainstudy.ValidateDurationMS(ms)
	if err != nil {
		return domainstudy.Operation{}, err
	}
	if at.IsZero() {
		at = s.now()
	}
	at = at.UTC().Truncate(time.Microsecond)
	return domainstudy.Operation{Location: s.loc, UserID: userID, WordID: wordID, OccurredAt: at, Day: domainstudy.LocalDay(at, s.loc), OperationKey: key, DurationMS: duration, StudySeconds: seconds}, nil
}

func (s *Service) GraduateLearn(ctx context.Context, in GraduateInput) (domainstudy.GraduateResult, error) {
	if in.DeckID <= 0 || in.SessionVersion <= 0 {
		return domainstudy.GraduateResult{}, domainstudy.ErrInvalidInput
	}
	op, err := s.operation(in.UserID, in.WordID, in.OccurredAt, in.OperationKey, in.DurationMS)
	if err != nil {
		return domainstudy.GraduateResult{}, err
	}
	op.DeckID, op.SessionVersion = in.DeckID, in.SessionVersion
	result, err := s.progress.GraduateLearn(ctx, op, in.HadErrors, s.engine)
	if err == nil {
		slog.DebugContext(ctx, "learn graduate completed", "word_id", op.WordID, "had_errors", in.HadErrors, "has_op_key", op.OperationKey != "",
			"status", result.Status, "due_at", result.DueAt, "sync_seq", result.SyncSeq)
	}
	return result, err
}

func (s *Service) validateDeck(ctx context.Context, userID int64, deckID *int64) error {
	if deckID == nil {
		return nil
	}
	exists, err := s.catalog.DeckAccessible(ctx, userID, *deckID)
	if err != nil {
		return err
	}
	if !exists {
		return domainstudy.ErrNotFound
	}
	return nil
}

func (s *Service) ReviewSession(ctx context.Context, userID int64, deckID *int64) (ReviewSessionResult, error) {
	return s.Review(ctx, userID, ReviewOptions{DeckID: deckID})
}

func (s *Service) ReviewQueue(ctx context.Context, userID int64, deckID *int64) (ReviewSessionResult, error) {
	return s.Review(ctx, userID, ReviewOptions{DeckID: deckID, Compact: true})
}

type ReviewOptions struct {
	DeckID  *int64
	Mode    string
	Limit   int
	Compact bool
}

func (s *Service) Review(ctx context.Context, userID int64, opts ReviewOptions) (ReviewSessionResult, error) {
	result := ReviewSessionResult{Items: []ReviewItem{}}
	mode, limit, err := domainstudy.ValidateReviewOptions(opts.Mode, opts.Limit)
	if err != nil {
		return result, err
	}
	if err := s.validateDeck(ctx, userID, opts.DeckID); err != nil {
		return result, err
	}
	now := s.now()
	day := domainstudy.LocalDay(now, s.loc)
	today, err := s.progress.Today(ctx, userID, day.Date)
	if err != nil {
		return result, err
	}
	result.TodayReviewed = today.ReviewedCount
	queue, err := s.progress.ReviewQueue(ctx, domainstudy.ReviewQueueQuery{
		Limit: limit, Compact: opts.Compact, UserID: userID, DeckID: opts.DeckID, Day: day, OccurredAt: now,
	})
	if err != nil {
		return result, err
	}
	for _, candidate := range queue {
		intervals, err := s.engine.PreviewIntervals(candidate.CardJSON, now)
		if err != nil {
			return result, err
		}
		result.Items = append(result.Items, ReviewItem{ScheduleVersion: candidate.ScheduleVersion, Word: candidate.Word, Intervals: intervals})
	}
	slog.DebugContext(ctx, "review queue built", "mode", mode, "compact", opts.Compact, "has_deck_filter", opts.DeckID != nil, "limit", limit,
		"today_reviewed", result.TodayReviewed, "items_count", len(result.Items))
	return result, nil
}

func (s *Service) SubmitReview(ctx context.Context, in ReviewInput) (domainstudy.ReviewResult, error) {
	if in.ScheduleVersion < 0 {
		return domainstudy.ReviewResult{}, domainstudy.ErrInvalidInput
	}
	if _, err := domainsrs.ParseRating(string(in.Rating)); err != nil {
		return domainstudy.ReviewResult{}, domainstudy.ErrInvalidInput
	}
	op, err := s.operation(in.UserID, in.WordID, in.OccurredAt, in.OperationKey, in.DurationMS)
	if err != nil {
		return domainstudy.ReviewResult{}, err
	}
	op.ScheduleVersion = in.ScheduleVersion
	result, err := s.progress.SubmitReview(ctx, op, in.Rating, s.engine)
	if err == nil {
		slog.DebugContext(ctx, "review submit completed", "word_id", op.WordID, "rating", in.Rating, "has_op_key", op.OperationKey != "",
			"status", result.Status, "reps", result.Reps, "lapses", result.Lapses, "due_at", result.DueAt, "sync_seq", result.SyncSeq)
	}
	return result, err
}

func (s *Service) ListWords(ctx context.Context, userID int64, filter string, deckID *int64, page, limit int) (WordListResult, error) {
	page, limit, err := domainstudy.ValidateWordListQuery(filter, page, limit)
	result := WordListResult{Items: []domainstudy.Word{}, Page: page, Limit: limit}
	if err != nil {
		return result, err
	}
	if err := s.validateDeck(ctx, userID, deckID); err != nil {
		return result, err
	}
	items, total, err := s.progress.ListWords(ctx, userID, filter, deckID, page, limit)
	if items != nil {
		result.Items = items
	}
	result.Total = total
	return result, err
}

func (s *Service) UpdateWordFlags(ctx context.Context, userID, wordID int64, patch domainstudy.WordFlagsPatch) (domainstudy.WordFlagsResult, error) {
	if err := domainstudy.ValidateWordFlagsPatch(patch); err != nil {
		return domainstudy.WordFlagsResult{}, err
	}
	return s.progress.UpdateWordFlags(ctx, userID, wordID, patch, s.now().UTC().Truncate(time.Microsecond))
}

func (s *Service) Stats(ctx context.Context, userID int64, days int) (domainstudy.StatsSummary, error) {
	result := domainstudy.StatsSummary{Checkins: []domainstudy.Checkin{}, Decks: []domainstudy.DeckSummary{}}
	days, err := domainstudy.ValidateStatsDays(days)
	if err != nil {
		return result, err
	}
	day := domainstudy.LocalDay(s.now(), s.loc)
	checkins, err := s.progress.Checkins(ctx, userID, day.Date, days)
	if err != nil {
		return result, err
	}
	if checkins != nil {
		result.Checkins = checkins
	}
	result.StreakDays, err = s.progress.StreakDays(ctx, userID, day.Date)
	if err != nil {
		return result, err
	}
	result.Totals, err = s.progress.Totals(ctx, userID, day.Date)
	if err != nil {
		return result, err
	}
	result.Preferences, err = s.progress.Preferences(ctx, userID)
	if err != nil {
		return result, err
	}
	result.Decks, err = s.ListDecks(ctx, userID)
	return result, err
}
