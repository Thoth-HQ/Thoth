package infrapersistencecapture

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/persistence"
)

type Repository struct {
	pool *pgxpool.Pool
	q    *db.Queries
}

func New(pool *pgxpool.Pool) *Repository { return &Repository{pool, db.New(pool)} }

func (r *Repository) Usage(ctx context.Context, u int64, day time.Time) (int, error) {
	n, err := r.q.CaptureUsage(ctx, db.CaptureUsageParams{UserID: u, UsageDate: pgtype.Date{Time: day, Valid: true}})
	return int(n), err
}

func (r *Repository) SpendCaptureQuota(ctx context.Context, u int64, day time.Time, limit int) error {
	if limit <= 0 {
		return d.ErrQuota
	}
	return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		q := r.q.WithTx(tx)
		n, err := q.SpendCaptureQuota(ctx, db.SpendCaptureQuotaParams{UserID: u, UsageDate: pgtype.Date{Time: day, Valid: true}, DailyLimit: infrapersistence.Count(limit)})
		if err != nil {
			return err
		}
		if n == 0 {
			return d.ErrQuota
		}
		return nil
	})
}

func (r *Repository) MatchWords(ctx context.Context, userID int64, tokens []d.Token) ([]d.Word, error) {
	p := db.MatchCaptureWordsParams{UserID: userID}
	for _, t := range tokens {
		p.Tokens = append(p.Tokens, t.Lemma)
		p.Surfaces = append(p.Surfaces, t.Surface)
		p.Sentences = append(p.Sentences, t.Sentence)
	}
	rows, err := r.q.MatchCaptureWords(ctx, p)
	if err != nil {
		return nil, err
	}
	words := make([]d.Word, len(rows))
	for i, w := range rows {
		words[i] = d.Word{Token: d.Token{Lemma: w.Lemma, Surface: w.Surface, Sentence: w.Sentence}, Article: w.Article, POS: w.POS, EN: w.EN, ZH: w.ZH, Status: w.Status}
		if w.WordID != 0 {
			words[i].WordID = &w.WordID
		}
	}
	return words, nil
}
