package infrapersistencecapture

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	a "thoth/backend/internal/application/capture"
	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/capture"
)

type Repository struct {
	pool *pgxpool.Pool
	q    *db.Queries
}

func New(pool *pgxpool.Pool) *Repository { return &Repository{pool, db.New(pool)} }

func translate(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return d.Missing
	}
	return err
}

func (r *Repository) Usage(ctx context.Context, u int64, day time.Time) (int, error) {
	n, err := r.q.CaptureUsage(ctx, db.CaptureUsageParams{UserID: u, UsageDate: pgtype.Date{Time: day, Valid: true}})
	return int(n), err
}

func (r *Repository) Delete(ctx context.Context, u, id int64) (string, error) {
	path, err := r.q.DeleteCapture(ctx, db.DeleteCaptureParams{UserID: u, ID: id})
	return path, translate(err)
}

func (r *Repository) List(ctx context.Context, u int64, f a.Filter) ([]d.Summary, int64, error) {
	rows, err := r.q.ListCaptures(ctx, db.ListCapturesParams{UserID: u, Category: f.Category, Search: f.Query, PageSize: int32(f.Limit), PageOffset: int32((f.Page - 1) * f.Limit)})
	var out []d.Summary
	var total int64
	for _, v := range rows {
		total = v.Total
		if v.ID != 0 {
			out = append(out, d.Summary{ID: v.ID, Category: v.Category, Excerpt: v.Excerpt, Enhanced: v.Enhanced, CreatedAt: v.CreatedAt, WordCount: v.WordCount, AddedCount: v.AddedCount})
		}
	}
	return out, total, err
}

func (r *Repository) Anchors(ctx context.Context, u, id int64) ([]d.Anchor, error) {
	rows, err := r.q.CaptureAnchors(ctx, db.CaptureAnchorsParams{UserID: u, WordID: id})
	out := make([]d.Anchor, len(rows))
	for i, v := range rows {
		out[i] = d.Anchor(v)
	}
	return out, err
}

func detail(ctx context.Context, q *db.Queries, c db.UserCapture) (d.Capture, error) {
	rows, err := q.CaptureWords(ctx, db.CaptureWordsParams{UserID: c.UserID, CaptureID: c.ID})
	result := d.Capture{ID: c.ID, Path: c.ImagePath, Category: c.Category, Text: c.ExtractedText, Context: c.Context, Enhanced: c.Enhanced, CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt}
	for _, w := range rows {
		result.Words = append(result.Words, d.Word{Token: d.Token{Lemma: w.Lemma, Surface: w.SurfaceForm, Sentence: w.ContextSentence}, WordID: w.WordID, AddedDeckID: w.AddedDeckID, Article: w.Article, POS: w.POS, EN: w.EN, Status: w.Status})
	}
	return result, err
}

func (r *Repository) Get(ctx context.Context, u, id int64) (d.Capture, error) {
	c, err := r.q.GetCapture(ctx, db.GetCaptureParams{UserID: u, ID: id})
	if err != nil {
		return d.Capture{}, translate(err)
	}
	return detail(ctx, r.q, c)
}

func (r *Repository) transaction(ctx context.Context, fn func(*db.Queries) error) error {
	return translate(pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error { return fn(r.q.WithTx(tx)) }))
}

func (r *Repository) Save(ctx context.Context, u int64, c a.Change) (result d.Capture, err error) {
	err = r.transaction(ctx, func(q *db.Queries) error {
		var row db.UserCapture
		var e error
		enhance := c.Context != nil
		refresh := c.ID == 0 || enhance
		if c.ID != 0 {
			old, e := q.LockCapture(ctx, db.LockCaptureParams{UserID: u, ID: c.ID})
			if e != nil {
				return e
			}
			refresh = refresh || c.Text != nil && *c.Text != old.ExtractedText
		}
		if enhance {
			if c.Limit <= 0 {
				return d.Quota
			}
			n, e := q.SpendCaptureQuota(ctx, db.SpendCaptureQuotaParams{UserID: u, UsageDate: pgtype.Date{Time: c.Day, Valid: true}, DailyLimit: int32(c.Limit)})
			if e != nil {
				return e
			}
			if n == 0 {
				return d.Quota
			}
		}
		if c.ID == 0 {
			p := db.CreateCaptureParams{UserID: u, ImagePath: c.Path, Category: *c.Category, ExtractedText: *c.Text, Enhanced: enhance}
			if enhance {
				p.Context = *c.Context
			}
			row, e = q.CreateCapture(ctx, p)
		} else {
			row, e = q.UpdateCapture(ctx, db.UpdateCaptureParams{UserID: u, ID: c.ID, Category: c.Category, ExtractedText: c.Text, Context: c.Context, Enhance: enhance})
		}
		if e != nil {
			return e
		}
		if refresh {
			p := db.RefreshCaptureWordsParams{UserID: u, CaptureID: row.ID}
			for _, t := range c.Tokens {
				p.Tokens = append(p.Tokens, t.Lemma)
				p.Surfaces = append(p.Surfaces, t.Surface)
				p.Sentences = append(p.Sentences, t.Sentence)
			}
			if e = q.RefreshCaptureWords(ctx, p); e != nil {
				return e
			}
		}
		result, e = detail(ctx, q, row)
		return e
	})
	return
}

func (r *Repository) Commit(ctx context.Context, u, id int64, ids []int64, deck *int64) (result d.Commit, err error) {
	err = r.transaction(ctx, func(q *db.Queries) error {
		c, e := q.LockCapture(ctx, db.LockCaptureParams{UserID: u, ID: id})
		if e != nil {
			return e
		}
		var target db.LockCaptureDeckRow
		if deck == nil {
			v, e := q.DefaultCaptureDeck(ctx, db.DefaultCaptureDeckParams{OwnerUserID: &u, Slug: fmt.Sprintf("user-%d-captured", u)})
			if e != nil {
				return e
			}
			target = db.LockCaptureDeckRow(v)
			if e = q.EnsureCaptureSettings(ctx, db.EnsureCaptureSettingsParams{UserID: u, DeckID: v.ID}); e != nil {
				return e
			}
		} else {
			target, e = q.LockCaptureDeck(ctx, db.LockCaptureDeckParams{OwnerUserID: &u, ID: *deck})
			if e != nil {
				return e
			}
		}
		n, e := q.MarkCapturedWords(ctx, db.MarkCapturedWordsParams{UserID: u, CaptureID: id, AddedDeckID: &target.ID, WordIds: ids})
		if e != nil {
			return e
		}
		if n != int64(len(ids)) {
			return d.Invalid
		}
		added, e := q.AddCapturedWords(ctx, db.AddCapturedWordsParams{OwnerUserID: &u, ID: target.ID, CaptureID: id, WordIds: ids})
		if e != nil {
			return e
		}
		if added > 0 {
			target.ContentVersion, e = q.BumpCaptureDeck(ctx, db.BumpCaptureDeckParams{OwnerUserID: &u, ID: target.ID})
			if e != nil {
				return e
			}
		}
		result = d.Commit{DeckID: target.ID, Name: target.Name, Version: target.ContentVersion, Added: added}
		result.Capture, e = detail(ctx, q, c)
		return e
	})
	return
}
