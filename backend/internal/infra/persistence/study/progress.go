package infrastudy

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/persistence"
)

type ProgressRepository struct {
	now     func() time.Time
	pool    *pgxpool.Pool
	queries *sqlcdb.Queries
}

var _ domainstudy.ProgressRepository = (*ProgressRepository)(nil)

func NewProgress(pool *pgxpool.Pool) *ProgressRepository {
	return &ProgressRepository{now: time.Now, pool: pool, queries: sqlcdb.New(pool)}
}

func (r *ProgressRepository) transaction(ctx context.Context, apply func(*sqlcdb.Queries) error) error {
	return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return apply(r.queries.WithTx(tx)) })
}

func lockSettings(ctx context.Context, q *sqlcdb.Queries, userID int64) (domainstudy.ActiveDeck, error) {
	if err := q.LockUserDeckSettings(ctx, userID); err != nil {
		return domainstudy.ActiveDeck{}, err
	}
	row, err := q.FindActiveDeck(ctx, userID)
	if !errors.Is(err, pgx.ErrNoRows) {
		return activeDeck(row), err
	}
	if err := activateFallback(ctx, q, userID, 0); err != nil {
		return domainstudy.ActiveDeck{}, err
	}
	row, err = q.FindActiveDeck(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return domainstudy.ActiveDeck{}, domainstudy.ErrNotFound
	}
	if err == nil {
		slog.DebugContext(ctx, "active deck fallback activated", "deck_id", row.ID)
	}
	return activeDeck(row), err
}

func (r *ProgressRepository) EnsureActiveDeck(ctx context.Context, userID int64) (domainstudy.ActiveDeck, error) {
	row, err := r.queries.FindActiveDeck(ctx, userID)
	if !errors.Is(err, pgx.ErrNoRows) {
		return activeDeck(row), err
	}
	var deck domainstudy.ActiveDeck
	err = r.transaction(ctx, func(q *sqlcdb.Queries) error {
		var err error
		deck, err = lockSettings(ctx, q, userID)
		return err
	})
	return deck, err
}

func (r *ProgressRepository) UpdateDeckSettings(ctx context.Context, userID, deckID int64, p domainstudy.DeckSettingsPatch) (domainstudy.DeckSummary, error) {
	var result domainstudy.DeckSummary
	err := r.transaction(ctx, func(q *sqlcdb.Queries) error {
		active, err := lockSettings(ctx, q, userID)
		if err != nil {
			return err
		}
		exists, err := q.DeckAccessible(ctx, sqlcdb.DeckAccessibleParams{UserID: userID, DeckID: deckID})
		if err != nil {
			return err
		}
		if !exists {
			return domainstudy.ErrNotFound
		}
		if p.IsActive != nil {
			if !*p.IsActive && active.ID == deckID {
				return domainstudy.ErrInvalidInput
			}
			if *p.IsActive {
				if err := q.DeactivateOtherDecks(ctx, sqlcdb.DeactivateOtherDecksParams{UserID: userID, DeckID: deckID}); err != nil {
					return err
				}
			}
		}
		err = q.UpsertUserDeckSettings(ctx, sqlcdb.UpsertUserDeckSettingsParams{
			UserID: userID, DeckID: deckID, DailyNewLimit: optionalInt32(p.DailyNewLimit),
			IsActive: p.IsActive, HideArticleBeforeAnswer: p.HideArticleBeforeAnswer,
		})
		if err != nil {
			return err
		}
		if p.IsActive != nil && *p.IsActive && active.ID != deckID {
			if err := q.BumpLearnSessionVersion(ctx, userID); err != nil {
				return err
			}
		}
		result, err = loadDeckSummary(ctx, q, userID, deckID)
		return err
	})
	return result, err
}

func ensureProgress(ctx context.Context, q *sqlcdb.Queries, userID, wordID int64) error {
	exists, err := q.WordExists(ctx, wordID)
	if err != nil {
		return err
	}
	if !exists {
		return domainstudy.ErrNotFound
	}
	return q.EnsureUserProgress(ctx, sqlcdb.EnsureUserProgressParams{UserID: userID, WordID: wordID})
}

func (r *ProgressRepository) UpdateWordFlags(ctx context.Context, userID, wordID int64, p domainstudy.WordFlagsPatch, now time.Time) (domainstudy.WordFlagsResult, error) {
	var result domainstudy.WordFlagsResult
	err := r.transaction(ctx, func(q *sqlcdb.Queries) error {
		if err := q.LockUserDeckSettings(ctx, userID); err != nil {
			return err
		}
		if err := ensureProgress(ctx, q, userID, wordID); err != nil {
			return err
		}
		current, err := q.LockUserProgressForFlags(ctx, sqlcdb.LockUserProgressForFlagsParams{UserID: userID, WordID: wordID})
		if err != nil {
			return err
		}
		status := current.Status
		if p.Mastered != nil {
			if *p.Mastered {
				status = "mastered"
			} else {
				status = domainstudy.ResolveUnmasterStatus(current.HasCard)
			}
		}
		row, err := q.UpdateWordFlags(ctx, sqlcdb.UpdateWordFlagsParams{
			UserID: userID, WordID: wordID, Status: status, IsFavorite: p.IsFavorite, OccurredAt: now,
		})
		if err != nil {
			return err
		}
		result = domainstudy.WordFlagsResult{WordID: row.WordID, Status: status, IsFavorite: row.IsFavorite, SyncSeq: row.SyncSeq}
		return nil
	})
	return result, err
}

const replayTTL = 7 * 24 * time.Hour

// PruneExpired removes replay data only. Business records have independent lifetimes.
func (r *ProgressRepository) PruneExpired(ctx context.Context) error {
	cutoff := r.now().Add(-replayTTL)
	return errors.Join(r.queries.PruneStudyOperations(ctx, cutoff), r.queries.PruneSprintSessions(ctx, cutoff))
}

func (r *ProgressRepository) accept(op *domainstudy.Operation) {
	op.OccurredAt = r.now().UTC().Truncate(time.Microsecond)
	op.Day = domainstudy.LocalDay(op.OccurredAt, op.Location)
}

// Serialize first use of a key before locking settings or creating progress.
func (r *ProgressRepository) runOperation(ctx context.Context, op domainstudy.Operation, kind string, payload []any, response any, apply func(*sqlcdb.Queries) error) (replayed bool, err error) {
	if op.OperationKey == "" {
		return false, domainstudy.ErrInvalidInput
	}
	err = r.transaction(ctx, func(q *sqlcdb.Queries) error {
		hash, err := infrapersistence.RequestHash(payload...)
		if err != nil {
			return err
		}
		key := sqlcdb.LockIdempotencyKeyParams{UserID: op.UserID, OperationKey: op.OperationKey}
		if err := q.LockIdempotencyKey(ctx, key); err != nil {
			return err
		}
		if err := q.DeleteExpiredStudyOperation(ctx, sqlcdb.DeleteExpiredStudyOperationParams{UserID: op.UserID, OperationKey: op.OperationKey, CreatedAt: r.now().Add(-replayTTL)}); err != nil {
			return err
		}
		saved, err := q.FindStudyOperation(ctx, sqlcdb.FindStudyOperationParams(key))
		if err == nil {
			if saved.Operation != kind || saved.WordID != op.WordID || (saved.RequestHash != "" && saved.RequestHash != hash) {
				slog.WarnContext(ctx, "idempotent operation conflict", "kind", kind, "word_id", op.WordID)
				return domainstudy.ErrConflict
			}
			slog.DebugContext(ctx, "idempotent operation replay", "kind", kind, "word_id", op.WordID)
			replayed = true
			return json.Unmarshal(saved.Response, response)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err := apply(q); err != nil {
			return err
		}
		raw, err := json.Marshal(response)
		if err != nil {
			return err
		}
		return q.InsertStudyOperation(ctx, sqlcdb.InsertStudyOperationParams{
			UserID: op.UserID, WordID: op.WordID, Operation: kind, OperationKey: op.OperationKey, RequestHash: hash, Response: raw, CreatedAt: r.now(),
		})
	})
	return replayed && err == nil, err
}

func (r *ProgressRepository) GraduateLearn(ctx context.Context, op domainstudy.Operation, hadErrors bool, engine *domainsrs.Engine) (domainstudy.GraduateResult, error) {
	var response graduateResponse
	replayed, err := r.runOperation(ctx, op, "learn_graduate", []any{op.WordID, hadErrors, op.DurationMS, op.DeckID, op.SessionVersion}, &response, func(q *sqlcdb.Queries) error {
		deck, err := lockSettings(ctx, q, op.UserID)
		if errors.Is(err, domainstudy.ErrNotFound) {
			return domainstudy.ErrConflict
		}
		if err != nil {
			return err
		}
		if deck.ID != op.DeckID || deck.SessionVersion != op.SessionVersion {
			return domainstudy.ErrConflict
		}
		member, err := q.DeckContainsWord(ctx, sqlcdb.DeckContainsWordParams{UserID: op.UserID, DeckID: deck.ID, WordID: op.WordID})
		if err != nil {
			return err
		}
		if !member {
			return domainstudy.ErrConflict
		}
		if err := q.EnsureUserProgress(ctx, sqlcdb.EnsureUserProgressParams{UserID: op.UserID, WordID: op.WordID}); err != nil {
			return err
		}
		row, err := q.LockUserProgressForGraduate(ctx, sqlcdb.LockUserProgressForGraduateParams{UserID: op.UserID, WordID: op.WordID})
		if err != nil {
			return err
		}
		r.accept(&op)
		state := domainstudy.ProgressSnapshot{WordID: op.WordID, Status: row.Status, DueAt: row.DueAt, Reps: int(row.Reps), Lapses: int(row.Lapses), SyncSeq: row.SyncSeq}
		var learned int
		if state.Status == "new" {
			checkin, err := today(ctx, q, op.UserID, op.Day.Date)
			if err != nil {
				return err
			}
			learned = checkin.LearnedCount
		}
		result, next, err := domainstudy.PlanGraduation(state, learned, deck.DailyNewLimit, op.OccurredAt, hadErrors, engine)
		if err != nil {
			return err
		}
		response = graduateResponse{
			SyncSeq: result.SyncSeq, WordID: result.WordID, Status: result.Status, DueAt: result.DueAt,
			Reps: result.Reps, Lapses: result.Lapses, AlreadyGraduated: result.AlreadyGraduated,
		}
		if next == nil {
			return nil
		}
		updated, err := record(ctx, q, op, *next, "learn", 1, 0)
		response.SyncSeq = updated.SyncSeq
		return err
	})
	return domainstudy.GraduateResult{
		Replayed: replayed, SyncSeq: response.SyncSeq, WordID: response.WordID, Status: response.Status,
		DueAt: response.DueAt, Reps: response.Reps, Lapses: response.Lapses, AlreadyGraduated: response.AlreadyGraduated,
	}, err
}

func (r *ProgressRepository) SubmitReview(ctx context.Context, op domainstudy.Operation, rating domainsrs.Rating, engine *domainsrs.Engine) (domainstudy.ReviewResult, error) {
	var response reviewResponse
	replayed, err := r.runOperation(ctx, op, "review_submit", []any{op.WordID, rating, op.ScheduleVersion, op.DurationMS}, &response, func(q *sqlcdb.Queries) error {
		if err := q.LockUserDeckSettings(ctx, op.UserID); err != nil {
			return err
		}
		if err := ensureProgress(ctx, q, op.UserID, op.WordID); err != nil {
			return err
		}
		row, err := q.LockUserProgressForReview(ctx, sqlcdb.LockUserProgressForReviewParams{UserID: op.UserID, WordID: op.WordID})
		if err != nil {
			return err
		}
		if row.ScheduleVersion != op.ScheduleVersion {
			return domainstudy.ErrConflict
		}
		r.accept(&op)
		state := domainstudy.ProgressSnapshot{WordID: op.WordID, Status: row.Status, DueAt: row.DueAt, CardJSON: row.FSRSCard, Reps: int(row.Reps), Lapses: int(row.Lapses), SyncSeq: row.SyncSeq}
		raw, err := q.GetLatestSameDayReviewRating(ctx, sqlcdb.GetLatestSameDayReviewRatingParams{
			UserID: op.UserID, WordID: op.WordID, DayStart: op.Day.Start, DayEnd: op.Day.End,
		})
		var latest *domainsrs.Rating
		if err == nil {
			latest = new(domainsrs.Rating(raw))
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		result, next, err := domainstudy.PlanReview(state, latest, op.OccurredAt, rating, engine)
		if err != nil {
			return err
		}
		result.ScheduleVersion = row.ScheduleVersion
		response = storedReview(result)
		if next == nil {
			return nil
		}
		var reviewed int32
		if latest == nil {
			reviewed = 1
		}
		updated, err := record(ctx, q, op, *next, "review", 0, reviewed)
		response.ScheduleVersion = updated.ScheduleVersion
		response.SyncSeq = updated.SyncSeq
		return err
	})
	result := response.result()
	result.Replayed = replayed
	return result, err
}

func record(ctx context.Context, q *sqlcdb.Queries, op domainstudy.Operation, next domainsrs.Result, mode string, learned, reviewed int32) (sqlcdb.UpdateProgressScheduledRow, error) {
	if next.Reps < 0 || next.Reps > math.MaxInt32 || next.Lapses < 0 || next.Lapses > math.MaxInt32 {
		return sqlcdb.UpdateProgressScheduledRow{}, domainsrs.ErrInvalidCard
	}
	updated, err := q.UpdateProgressScheduled(ctx, sqlcdb.UpdateProgressScheduledParams{
		UserID: op.UserID, WordID: op.WordID, FSRSCard: next.CardJSON, DueAt: next.DueAt,
		Reps: int32(next.Reps), Lapses: int32(next.Lapses), OccurredAt: op.OccurredAt,
	})
	if err != nil {
		return sqlcdb.UpdateProgressScheduledRow{}, err
	}
	err = q.InsertReviewLog(ctx, sqlcdb.InsertReviewLogParams{
		UserID: op.UserID, WordID: op.WordID, Mode: mode, Rating: string(next.Rating), ReviewedAt: op.OccurredAt, DurationMs: optionalInt32(op.DurationMS),
	})
	if err != nil {
		return sqlcdb.UpdateProgressScheduledRow{}, err
	}
	return updated, addCheckin(ctx, q, op, learned, reviewed)
}

func addCheckin(ctx context.Context, q *sqlcdb.Queries, op domainstudy.Operation, learned, reviewed int32) error {
	if op.StudySeconds < 0 || op.StudySeconds > math.MaxInt32 {
		return domainstudy.ErrInvalidInput
	}
	var date pgtype.Date
	if err := date.Scan(op.Day.Date); err != nil {
		return err
	}
	return q.UpsertDailyCheckin(ctx, sqlcdb.UpsertDailyCheckinParams{
		UserID: op.UserID, CheckinDate: date, LearnedCount: learned, ReviewedCount: reviewed, StudySeconds: int32(op.StudySeconds),
	})
}

func (r *ProgressRepository) reviewRows(ctx context.Context, query domainstudy.ReviewQueueQuery) ([]sqlcdb.ListReviewQueueRow, error) {
	var batch *int32
	if query.Limit > 0 {
		batch = new(infrapersistence.Count(query.Limit))
	}
	return r.queries.ListReviewQueue(ctx, sqlcdb.ListReviewQueueParams{
		UserID: query.UserID, DeckID: query.DeckID, DayStart: query.Day.Start, DayEnd: query.Day.End,
		OccurredAt: query.OccurredAt, BatchLimit: batch,
	})
}

func (r *ProgressRepository) ReviewQueue(ctx context.Context, query domainstudy.ReviewQueueQuery) ([]domainstudy.ReviewCandidate, error) {
	rows, err := r.reviewRows(ctx, query)
	if err != nil {
		return nil, err
	}
	queue := make([]domainstudy.ReviewCandidate, len(rows))
	for i, row := range rows {
		queue[i] = domainstudy.ReviewCandidate{ScheduleVersion: row.ScheduleVersion, Word: domainstudy.Word{ID: row.WordID}, CardJSON: row.FSRSCard}
	}
	if query.Compact || len(rows) == 0 {
		return queue, nil
	}
	ids := make([]int64, len(rows))
	positions := make(map[int64]int, len(rows))
	for i, row := range rows {
		ids[i] = row.WordID
		positions[row.WordID] = i
	}
	words, err := r.queries.ListReviewWords(ctx, ids)
	if err != nil {
		return nil, err
	}
	if len(words) != len(rows) {
		return nil, domainstudy.ErrNotFound
	}
	for _, raw := range words {
		word, err := lexicalWord(raw)
		if err != nil {
			return nil, err
		}
		i := positions[word.ID]
		row := rows[i]
		word.Status, word.IsFavorite, word.DueAt = row.Status, row.IsFavorite, row.DueAt
		word.Reps, word.Lapses = int(row.Reps), int(row.Lapses)
		queue[i].Word = word
	}
	return queue, nil
}

func (r *ProgressRepository) ListWords(ctx context.Context, userID int64, filter string, deckID *int64, page, limit int) ([]domainstudy.Word, int, error) {
	count := sqlcdb.CountFavoriteWordsParams{UserID: userID, DeckID: deckID}
	list := sqlcdb.ListFavoriteWordsParams{UserID: userID, DeckID: deckID, PageOffset: int64((page - 1) * limit), PageSize: infrapersistence.Count(limit)}
	q := r.queries
	switch filter {
	case "favorites":
		total, err := q.CountFavoriteWords(ctx, count)
		if err != nil {
			return nil, 0, err
		}
		rows, err := q.ListFavoriteWords(ctx, list)
		return mapWords(rows, total, err)
	case "mastered":
		total, err := q.CountMasteredWords(ctx, sqlcdb.CountMasteredWordsParams(count))
		if err != nil {
			return nil, 0, err
		}
		rows, err := q.ListMasteredWords(ctx, sqlcdb.ListMasteredWordsParams(list))
		return mapWords(rows, total, err)
	case "learned":
		total, err := q.CountLearnedWords(ctx, sqlcdb.CountLearnedWordsParams(count))
		if err != nil {
			return nil, 0, err
		}
		rows, err := q.ListLearnedWords(ctx, sqlcdb.ListLearnedWordsParams(list))
		return mapWords(rows, total, err)
	default:
		return nil, 0, domainstudy.ErrInvalidInput
	}
}

func today(ctx context.Context, q *sqlcdb.Queries, userID int64, date string) (domainstudy.Checkin, error) {
	var day pgtype.Date
	if err := day.Scan(date); err != nil {
		return domainstudy.Checkin{}, err
	}
	row, err := q.GetTodayCheckin(ctx, sqlcdb.GetTodayCheckinParams{UserID: userID, CheckinDate: day})
	return domainstudy.Checkin{Date: date, LearnedCount: int(row.LearnedCount), ReviewedCount: int(row.ReviewedCount), StudySeconds: int(row.StudySeconds)}, err
}

func (r *ProgressRepository) Today(ctx context.Context, userID int64, date string) (domainstudy.Checkin, error) {
	return today(ctx, r.queries, userID, date)
}

func (r *ProgressRepository) StreakDays(ctx context.Context, userID int64, date string) (int, error) {
	var day pgtype.Date
	if err := day.Scan(date); err != nil {
		return 0, err
	}
	days, err := r.queries.GetStreakDays(ctx, sqlcdb.GetStreakDaysParams{UserID: userID, Today: day})
	return int(days), err
}

func (r *ProgressRepository) CountHomeBounded(ctx context.Context, userID, deckID int64, now time.Time, learnCap int) (int, int, error) {
	row, err := r.queries.CountHomeBounded(ctx, sqlcdb.CountHomeBoundedParams{
		UserID: userID, DeckID: deckID, OccurredAt: now, LearnCap: infrapersistence.Count(learnCap),
	})
	return int(row.LearnRemaining), int(row.ReviewDue), err
}

func (r *ProgressRepository) Checkins(ctx context.Context, userID int64, date string, days int) ([]domainstudy.Checkin, error) {
	var day pgtype.Date
	if err := day.Scan(date); err != nil {
		return nil, err
	}
	rows, err := r.queries.ListCheckinsWindow(ctx, sqlcdb.ListCheckinsWindowParams{UserID: userID, Today: day, Days: infrapersistence.Count(days)})
	if err != nil {
		return nil, err
	}
	checkins := make([]domainstudy.Checkin, len(rows))
	for i, row := range rows {
		checkins[i] = domainstudy.Checkin{Date: row.Date, LearnedCount: int(row.LearnedCount), ReviewedCount: int(row.ReviewedCount), StudySeconds: int(row.StudySeconds)}
	}
	return checkins, nil
}

func (r *ProgressRepository) Totals(ctx context.Context, userID int64, date string) (domainstudy.Totals, error) {
	var day pgtype.Date
	if err := day.Scan(date); err != nil {
		return domainstudy.Totals{}, err
	}
	row, err := r.queries.GetProgressTotals(ctx, sqlcdb.GetProgressTotalsParams{UserID: userID, Today: day})
	return domainstudy.Totals{Learned: int(row.Learned), Mastered: int(row.Mastered), Favorites: int(row.Favorites),
		Notes: int(row.Notes), Sentences: int(row.Sentences), TodayStudySeconds: int(row.TodayStudySeconds)}, err
}

func (r *ProgressRepository) PullProgress(ctx context.Context, userID, sinceSeq int64, limit int) ([]domainstudy.ProgressItem, error) {
	rows, err := r.queries.PullProgress(ctx, sqlcdb.PullProgressParams{UserID: userID, SinceSeq: sinceSeq, PageSize: infrapersistence.Count(limit)})
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.ProgressItem, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.ProgressItem{ScheduleVersion: row.ScheduleVersion, WordID: row.WordID, Status: row.Status, IsFavorite: row.IsFavorite, DueAt: row.DueAt,
			Reps: int(row.Reps), Lapses: int(row.Lapses), SyncSeq: row.SyncSeq, UpdatedAt: row.UpdatedAt}
	}
	return items, nil
}
