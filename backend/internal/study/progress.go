package study

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"thoth/backend/internal/srs"
)

type GraduateResult struct {
	WordID           int64     `json:"word_id"`
	Status           string    `json:"status"`
	DueAt            time.Time `json:"due_at"`
	Reps             int       `json:"reps"`
	Lapses           int       `json:"lapses"`
	AlreadyGraduated bool      `json:"already_graduated"`
}

type ReviewResult struct {
	AlreadyReviewed bool      `json:"already_reviewed"`
	WordID          int64     `json:"word_id"`
	Status          string    `json:"status"`
	DueAt           time.Time `json:"due_at"`
	Reps            int       `json:"reps"`
	Lapses          int       `json:"lapses"`
}

func checkWord(ctx context.Context, tx pgx.Tx, wordID int64) error {
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM words WHERE id=$1)`, wordID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrNotFound
	}
	return nil
}

func ensureProgress(ctx context.Context, tx pgx.Tx, userID, wordID int64) error {
	if err := checkWord(ctx, tx, wordID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO user_progress(user_id,word_id,status) VALUES($1,$2,'new')
 ON CONFLICT(user_id,word_id) DO NOTHING`, userID, wordID)
	return err
}

func (s *Service) GraduateLearn(ctx context.Context, userID, wordID int64, hadErrors bool) (GraduateResult, error) {
	result := GraduateResult{WordID: wordID, Status: "learned"}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		active, err := lockSettings(ctx, tx, userID)
		if err != nil {
			return err
		}
		if err := ensureProgress(ctx, tx, userID, wordID); err != nil {
			return err
		}
		var status string
		var due *time.Time
		err = tx.QueryRow(ctx, `SELECT status,due_at,reps,lapses FROM user_progress
 WHERE user_id=$1 AND word_id=$2 FOR UPDATE`, userID, wordID).Scan(&status, &due, &result.Reps, &result.Lapses)
		if err != nil {
			return err
		}
		switch status {
		case "mastered":
			return ErrWordMastered
		case "learned":
			if due == nil {
				return srs.ErrInvalidCard
			}
			result.DueAt = due.UTC()
			result.AlreadyGraduated = true
			return nil
		}
		now := s.now().UTC().Truncate(time.Microsecond)
		date, _, _ := s.day(now)
		var learned int
		err = tx.QueryRow(ctx, `SELECT coalesce(max(learned_count),0) FROM daily_checkins
 WHERE user_id=$1 AND checkin_date=$2`, userID, date).Scan(&learned)
		if err != nil {
			return err
		}
		if learned >= active.DailyNewLimit {
			return ErrDailyLimitReached
		}
		next, err := s.srs.Graduate(now, hadErrors)
		if err != nil {
			return err
		}
		result.DueAt, result.Reps, result.Lapses = next.DueAt, next.Reps, next.Lapses
		return s.record(ctx, tx, userID, wordID, now, next, "learn", next.Rating)
	})
	return result, err
}

func (s *Service) SubmitReview(ctx context.Context, userID, wordID int64, rating srs.Rating) (ReviewResult, error) {
	var result ReviewResult
	if _, err := srs.ParseRating(string(rating)); err != nil {
		return result, ErrInvalidInput
	}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var status string
		var card []byte
		var due *time.Time
		err := tx.QueryRow(ctx, `SELECT status,fsrs_card,due_at,reps,lapses FROM user_progress
 WHERE user_id=$1 AND word_id=$2 FOR UPDATE`, userID, wordID).Scan(&status, &card, &due, &result.Reps, &result.Lapses)
		if errors.Is(err, pgx.ErrNoRows) {
			if err := checkWord(ctx, tx, wordID); err != nil {
				return err
			}
			return ErrNotLearned
		}
		if err != nil {
			return err
		}
		if status != "learned" {
			return ErrNotLearned
		}
		now := s.now().UTC().Truncate(time.Microsecond)
		result.WordID, result.Status = wordID, status
		if due == nil || due.After(now) {
			_, start, end := s.day(now)
			var latest srs.Rating
			err := tx.QueryRow(ctx, `SELECT rating FROM review_logs
 WHERE user_id=$1 AND word_id=$2 AND mode='review' AND reviewed_at>=$3 AND reviewed_at<$4
 ORDER BY reviewed_at DESC, id DESC LIMIT 1`, userID, wordID, start, end).Scan(&latest)
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotDue
			}
			if err != nil {
				return err
			}
			if latest != srs.RatingAgain {
				if due == nil {
					return srs.ErrInvalidCard
				}
				result.DueAt, result.AlreadyReviewed = due.UTC(), true
				return nil
			}
		}
		next, err := s.srs.Review(card, now, rating)
		if err != nil {
			return err
		}
		result.DueAt, result.Reps, result.Lapses = next.DueAt, next.Reps, next.Lapses
		return s.record(ctx, tx, userID, wordID, now, next, "review", next.Rating)
	})
	return result, err
}

func (s *Service) record(ctx context.Context, tx pgx.Tx, userID, wordID int64, now time.Time, next srs.Result, mode string, rating srs.Rating) error {
	date, start, end := s.day(now)
	learned, reviewed := 1, 0
	if mode == "review" {
		learned = 0
		var seen bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM review_logs WHERE user_id=$1 AND word_id=$2
 AND mode='review' AND reviewed_at>=$3 AND reviewed_at<$4)`, userID, wordID, start, end).Scan(&seen)
		if err != nil {
			return err
		}
		if !seen {
			reviewed = 1
		}
	}
	_, err := tx.Exec(ctx, `UPDATE user_progress SET status='learned',fsrs_card=$3,due_at=$4,reps=$5,lapses=$6,last_review_at=$7,updated_at=$7
 WHERE user_id=$1 AND word_id=$2`, userID, wordID, next.CardJSON, next.DueAt, next.Reps, next.Lapses, now)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO review_logs(user_id,word_id,mode,rating,reviewed_at) VALUES($1,$2,$3,$4,$5)`, userID, wordID, mode, rating, now)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO daily_checkins AS c(user_id,checkin_date,learned_count,reviewed_count) VALUES($1,$2,$3,$4)
 ON CONFLICT(user_id,checkin_date) DO UPDATE SET learned_count=c.learned_count+excluded.learned_count,
 reviewed_count=c.reviewed_count+excluded.reviewed_count WHERE c.user_id=$1`, userID, date, learned, reviewed)
	return err
}

type WordFlagsPatch struct {
	IsFavorite *bool `json:"is_favorite"`
	Mastered   *bool `json:"mastered"`
}

type WordFlagsResult struct {
	WordID     int64  `json:"word_id"`
	Status     string `json:"status"`
	IsFavorite bool   `json:"is_favorite"`
}

func (s *Service) UpdateWordFlags(ctx context.Context, userID, wordID int64, p WordFlagsPatch) (WordFlagsResult, error) {
	var result WordFlagsResult
	if p == (WordFlagsPatch{}) {
		return result, ErrInvalidInput
	}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if err := ensureProgress(ctx, tx, userID, wordID); err != nil {
			return err
		}
		var hasCard bool
		err := tx.QueryRow(ctx, `SELECT status,fsrs_card IS NOT NULL FROM user_progress
 WHERE user_id=$1 AND word_id=$2 FOR UPDATE`, userID, wordID).Scan(&result.Status, &hasCard)
		if err != nil {
			return err
		}
		if p.Mastered != nil {
			switch {
			case *p.Mastered:
				result.Status = "mastered"
			case hasCard:
				result.Status = "learned"
			default:
				result.Status = "new"
			}
		}
		return tx.QueryRow(ctx, `UPDATE user_progress SET status=$3,is_favorite=coalesce($4,is_favorite),updated_at=$5
 WHERE user_id=$1 AND word_id=$2 RETURNING word_id,is_favorite`, userID, wordID, result.Status, p.IsFavorite, s.now()).Scan(&result.WordID, &result.IsFavorite)
	})
	return result, err
}
