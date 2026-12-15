package study

import (
	"context"

	"github.com/jackc/pgx/v5"
)

type HomeSummary struct {
	ActiveDeck     ActiveDeck `json:"active_deck"`
	LearnRemaining int        `json:"learn_remaining"`
	ReviewDue      int        `json:"review_due"`
	TodayLearned   int        `json:"today_learned"`
	TodayReviewed  int        `json:"today_reviewed"`
	CheckedInToday bool       `json:"checked_in_today"`
	StreakDays     int        `json:"streak_days"`
}

func (s *Service) today(ctx context.Context, userID int64, date string) (int, int, error) {
	var learned, reviewed int
	err := s.pool.QueryRow(ctx, `SELECT coalesce(max(learned_count),0),coalesce(max(reviewed_count),0)
 FROM daily_checkins WHERE user_id=$1 AND checkin_date=$2`, userID, date).Scan(&learned, &reviewed)
	return learned, reviewed, err
}

func (s *Service) streak(ctx context.Context, userID int64, date string) (int, error) {
	var days int
	err := s.pool.QueryRow(ctx, `WITH activity AS (
 SELECT $2::date-checkin_date AS age,row_number() OVER (ORDER BY checkin_date DESC)-1 AS position
 FROM daily_checkins WHERE user_id=$1 AND checkin_date<=$2 AND (learned_count>0 OR reviewed_count>0))
 SELECT count(*) FROM activity WHERE age-position=(SELECT min(age) FROM activity) AND age-position<=1`, userID, date).Scan(&days)
	return days, err
}

func (s *Service) Home(ctx context.Context, userID int64) (HomeSummary, error) {
	var h HomeSummary
	deck, err := s.ensureActiveDeck(ctx, userID)
	if err != nil {
		return h, err
	}
	h.ActiveDeck = deck
	now := s.now()
	date, _, _ := s.day(now)
	h.TodayLearned, h.TodayReviewed, err = s.today(ctx, userID, date)
	if err != nil {
		return h, err
	}
	h.CheckedInToday = h.TodayLearned+h.TodayReviewed > 0
	h.StreakDays, err = s.streak(ctx, userID, date)
	if err != nil {
		return h, err
	}
	learnCap := max(0, deck.DailyNewLimit-h.TodayLearned)
	reviewCap := max(0, deck.DailyReviewLimit-h.TodayReviewed)
	if learnCap == 0 && reviewCap == 0 {
		return h, nil
	}
	err = s.pool.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM (
  SELECT 1 FROM deck_words dw
  LEFT JOIN user_progress up ON up.word_id=dw.word_id AND up.user_id=$1
  WHERE dw.deck_id=$2 AND COALESCE(up.status,'new')='new'
  LIMIT $4
 ) n),
 (SELECT count(*) FROM (
  SELECT 1 FROM user_progress
  WHERE user_id=$1 AND status='learned' AND due_at<=$3
  LIMIT $5
 ) r)`, userID, deck.ID, now, learnCap, reviewCap).Scan(&h.LearnRemaining, &h.ReviewDue)
	return h, err
}

type Checkin struct {
	Date          string `json:"date"`
	LearnedCount  int    `json:"learned_count"`
	ReviewedCount int    `json:"reviewed_count"`
}

type Totals struct {
	Learned   int `json:"learned"`
	Mastered  int `json:"mastered"`
	Favorites int `json:"favorites"`
}

type StatsResult struct {
	Checkins   []Checkin     `json:"checkins"`
	StreakDays int           `json:"streak_days"`
	Totals     Totals        `json:"totals"`
	Decks      []DeckSummary `json:"decks"`
}

func (s *Service) Stats(ctx context.Context, userID int64, days int) (StatsResult, error) {
	result := StatsResult{Checkins: []Checkin{}, Decks: []DeckSummary{}}
	if days == 0 {
		days = 30
	}
	if days < 1 || days > 365 {
		return result, ErrInvalidInput
	}
	date, _, _ := s.day(s.now())
	rows, err := s.pool.Query(ctx, `SELECT to_char(checkin_date,'YYYY-MM-DD'),learned_count,reviewed_count
 FROM daily_checkins WHERE user_id=$1 AND checkin_date>$2::date-$3::int AND checkin_date<=$2 ORDER BY checkin_date`, userID, date, days)
	if err != nil {
		return result, err
	}
	result.Checkins, err = pgx.AppendRows(result.Checkins, rows, pgx.RowToStructByPos[Checkin])
	if err != nil {
		return result, err
	}
	result.StreakDays, err = s.streak(ctx, userID, date)
	if err != nil {
		return result, err
	}
	err = s.pool.QueryRow(ctx, `SELECT count(*) FILTER(WHERE status='learned'),count(*) FILTER(WHERE status='mastered'),
 count(*) FILTER(WHERE is_favorite) FROM user_progress WHERE user_id=$1`, userID).Scan(&result.Totals.Learned, &result.Totals.Mastered, &result.Totals.Favorites)
	if err != nil {
		return result, err
	}
	result.Decks, err = s.ListDecks(ctx, userID)
	return result, err
}
