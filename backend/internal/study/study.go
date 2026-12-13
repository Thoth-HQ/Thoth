package study

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"thoth/backend/internal/srs"
)

var (
	ErrInvalidInput      = errors.New("invalid study input")
	ErrNotFound          = errors.New("word or deck not found")
	ErrWordMastered      = errors.New("word already mastered")
	ErrNotDue            = errors.New("word not due for review")
	ErrDailyLimitReached = errors.New("daily new limit reached")
	ErrNotLearned        = errors.New("word not learned")
)

type Service struct {
	pool *pgxpool.Pool
	srs  *srs.Engine
	loc  *time.Location
	now  func() time.Time
}

func New(pool *pgxpool.Pool, engine *srs.Engine, loc *time.Location) *Service {
	return &Service{pool: pool, srs: engine, loc: loc, now: time.Now}
}

func (s *Service) day(now time.Time) (string, time.Time, time.Time) {
	y, m, d := now.In(s.loc).Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, s.loc)
	return start.Format(time.DateOnly), start.UTC(), start.AddDate(0, 0, 1).UTC()
}

type ActiveDeck struct {
	ID                      int64  `json:"id"`
	Slug                    string `json:"slug"`
	Name                    string `json:"name"`
	DailyNewLimit           int    `json:"daily_new_limit"`
	DailyReviewLimit        int    `json:"daily_review_limit"`
	HideArticleBeforeAnswer bool   `json:"hide_article_before_answer"`
}

type DeckSummary struct {
	ActiveDeck
	Description   string `json:"description"`
	TotalWords    int    `json:"total_words"`
	LearnedWords  int    `json:"learned_words"`
	MasteredWords int    `json:"mastered_words"`
	IsActive      bool   `json:"is_active"`
}

type DeckSettingsPatch struct {
	DailyNewLimit           *int  `json:"daily_new_limit"`
	DailyReviewLimit        *int  `json:"daily_review_limit"`
	HideArticleBeforeAnswer *bool `json:"hide_article_before_answer"`
	IsActive                *bool `json:"is_active"`
}

const activeSQL = `SELECT d.id,d.slug,d.name,u.daily_new_limit,u.daily_review_limit,u.hide_article_before_answer
 FROM user_deck_settings u JOIN decks d ON d.id=u.deck_id
 WHERE u.user_id=$1 AND u.is_active AND d.is_public`

func readActive(row pgx.Row) (ActiveDeck, error) {
	var d ActiveDeck
	err := row.Scan(&d.ID, &d.Slug, &d.Name, &d.DailyNewLimit, &d.DailyReviewLimit, &d.HideArticleBeforeAnswer)
	return d, err
}

func lockSettings(ctx context.Context, tx pgx.Tx, userID int64) (ActiveDeck, error) {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('thoth.user_deck_settings'), hashtext($1::text))`, strconv.FormatInt(userID, 10)); err != nil {
		return ActiveDeck{}, err
	}
	d, err := readActive(tx.QueryRow(ctx, activeSQL, userID))
	if !errors.Is(err, pgx.ErrNoRows) {
		return d, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO user_deck_settings(user_id,deck_id,is_active)
 SELECT $1,id,true FROM decks WHERE is_public ORDER BY (slug='dutch-general') DESC,id LIMIT 1
 ON CONFLICT DO NOTHING`, userID)
	if err != nil {
		return d, err
	}
	_, err = tx.Exec(ctx, `UPDATE user_deck_settings SET is_active=true,updated_at=now()
 WHERE user_id=$1 AND deck_id=(SELECT id FROM decks WHERE is_public ORDER BY (slug='dutch-general') DESC,id LIMIT 1)
 AND NOT EXISTS (SELECT 1 FROM user_deck_settings WHERE user_id=$1 AND is_active)`, userID)
	if err != nil {
		return d, err
	}
	d, err = readActive(tx.QueryRow(ctx, activeSQL, userID))
	if errors.Is(err, pgx.ErrNoRows) {
		return d, ErrNotFound
	}
	return d, err
}

func (s *Service) ensureActiveDeck(ctx context.Context, userID int64) (ActiveDeck, error) {
	d, err := readActive(s.pool.QueryRow(ctx, activeSQL, userID))
	if errors.Is(err, pgx.ErrNoRows) {
		err = pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
			var e error
			d, e = lockSettings(ctx, tx, userID)
			return e
		})
	}
	return d, err
}

const decksSQL = `SELECT d.id,d.slug,d.name,coalesce(u.daily_new_limit,20),coalesce(u.daily_review_limit,100),
 coalesce(u.hide_article_before_answer,false),d.description,count(dw.word_id),
 count(*) FILTER(WHERE p.status='learned'),count(*) FILTER(WHERE p.status='mastered'),coalesce(u.is_active,false)
 FROM decks d LEFT JOIN user_deck_settings u ON u.deck_id=d.id AND u.user_id=$1
 LEFT JOIN deck_words dw ON dw.deck_id=d.id
 LEFT JOIN user_progress p ON p.word_id=dw.word_id AND p.user_id=$1
 WHERE d.is_public AND ($2::bigint IS NULL OR d.id=$2)
 GROUP BY d.id,u.user_id,u.deck_id ORDER BY d.id`

func (s *Service) ListDecks(ctx context.Context, userID int64) ([]DeckSummary, error) {
	decks := []DeckSummary{}
	if _, err := s.ensureActiveDeck(ctx, userID); err != nil {
		if errors.Is(err, ErrNotFound) {
			return decks, nil
		}
		return nil, err
	}
	rows, err := s.pool.Query(ctx, decksSQL, userID, nil)
	if err != nil {
		return nil, err
	}
	return pgx.AppendRows(decks, rows, pgx.RowToStructByPos[DeckSummary])
}

func (s *Service) UpdateDeckSettings(ctx context.Context, userID, deckID int64, p DeckSettingsPatch) (DeckSummary, error) {
	var d DeckSummary
	invalid := func(n *int) bool { return n != nil && (*n <= 0 || *n > 2147483647) }
	if p == (DeckSettingsPatch{}) || invalid(p.DailyNewLimit) || invalid(p.DailyReviewLimit) {
		return d, ErrInvalidInput
	}
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, deckExists, deckID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		active, err := lockSettings(ctx, tx, userID)
		if err != nil {
			return err
		}
		if p.IsActive != nil {
			if !*p.IsActive && active.ID == deckID {
				return ErrInvalidInput
			}
			if *p.IsActive {
				_, err = tx.Exec(ctx, `UPDATE user_deck_settings SET is_active=false,updated_at=now()
 WHERE user_id=$1 AND is_active AND deck_id<>$2`, userID, deckID)
				if err != nil {
					return err
				}
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO user_deck_settings AS u(user_id,deck_id,daily_new_limit,daily_review_limit,hide_article_before_answer,is_active)
 VALUES($1,$2,coalesce($3::int,20),coalesce($4::int,100),coalesce($5::boolean,false),coalesce($6::boolean,false))
 ON CONFLICT(user_id,deck_id) DO UPDATE SET daily_new_limit=coalesce($3,u.daily_new_limit),
 daily_review_limit=coalesce($4,u.daily_review_limit),hide_article_before_answer=coalesce($5,u.hide_article_before_answer),
 is_active=coalesce($6,u.is_active),updated_at=now() WHERE u.user_id=$1`,
			userID, deckID, p.DailyNewLimit, p.DailyReviewLimit, p.HideArticleBeforeAnswer, p.IsActive)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, decksSQL, userID, deckID)
		if err != nil {
			return err
		}
		d, err = pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[DeckSummary])
		return err
	})
	return d, err
}

const deckExists = `SELECT EXISTS(SELECT 1 FROM decks WHERE is_public AND id=$1)`

func (s *Service) validateDeck(ctx context.Context, id *int64) error {
	if id == nil {
		return nil
	}
	var exists bool
	if err := s.pool.QueryRow(ctx, deckExists, *id).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrNotFound
	}
	return nil
}
