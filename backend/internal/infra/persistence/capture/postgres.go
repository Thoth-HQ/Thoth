package infrapersistencecapture

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	a "thoth/backend/internal/application/capture"
	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/capture"
	"thoth/backend/internal/infra/persistence"
)

type Repository struct {
	pool *pgxpool.Pool
	q    *db.Queries
}

func New(pool *pgxpool.Pool) *Repository { return &Repository{pool, db.New(pool)} }

func translate(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return d.ErrMissing
	}
	return err
}

func (r *Repository) Usage(ctx context.Context, u int64, day time.Time) (int, error) {
	n, err := r.q.CaptureUsage(ctx, db.CaptureUsageParams{UserID: u, UsageDate: pgtype.Date{Time: day, Valid: true}})
	return int(n), err
}

func (r *Repository) SpendCaptureQuota(ctx context.Context, u int64, day time.Time, limit int) error {
	if limit <= 0 {
		return d.ErrQuota
	}
	return r.transaction(ctx, func(q *db.Queries) error {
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

func (r *Repository) CountUserCaptures(ctx context.Context, u int64) (int64, error) {
	return r.q.CountUserCaptures(ctx, u)
}

func (r *Repository) List(ctx context.Context, u int64, f a.Filter) ([]d.Summary, int64, error) {
	rows, err := r.q.ListCaptures(ctx, db.ListCapturesParams{UserID: u, Category: f.Category, Search: f.Query, PageSize: infrapersistence.Count(f.Limit), PageOffset: infrapersistence.Count((f.Page - 1) * f.Limit)})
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
		if c.ID == 0 {
			// Recheck after serialization because another upload may have filled the last slot.
			if e = q.LockCaptureCapacity(ctx, u); e != nil {
				return e
			}
			var count int64
			count, e = q.CountUserCaptures(ctx, u)
			if e != nil {
				return e
			}
			if count >= int64(c.MaxPerUser) {
				return d.ErrStorageFull
			}
			p := db.CreateCaptureParams{UserID: u, ImagePath: c.Path, Category: *c.Category, ExtractedText: *c.Text, Enhanced: enhance}
			if enhance {
				p.Context = *c.Context
			}
			row, e = q.CreateCapture(ctx, p)
		} else {
			var old db.UserCapture
			old, e = q.LockCapture(ctx, db.LockCaptureParams{UserID: u, ID: c.ID})
			if e != nil {
				return e
			}
			if c.ExpectedUpdatedAt != nil && !old.UpdatedAt.Equal(*c.ExpectedUpdatedAt) {
				return d.ErrConflict
			}
			refresh = refresh || c.Text != nil && *c.Text != old.ExtractedText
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

func (r *Repository) Commit(ctx context.Context, u int64, req a.CommitRequest) (result d.Commit, err error) {
	err = r.transaction(ctx, func(q *db.Queries) error {
		var hash string
		var e error
		if req.OperationKey != "" {
			hash, e = infrapersistence.RequestHash(req.CaptureID, req.WordIDs, req.DeckID)
			if e != nil {
				return e
			}
			key := db.LockIdempotencyKeyParams{UserID: u, OperationKey: req.OperationKey}
			if e = q.LockIdempotencyKey(ctx, key); e != nil {
				return e
			}
			saved, e := q.FindCaptureCommit(ctx, db.FindCaptureCommitParams(key))
			if e == nil {
				if saved.RequestHash != hash {
					return d.ErrConflict
				}
				return json.Unmarshal(saved.Response, &result)
			}
			if !errors.Is(e, pgx.ErrNoRows) {
				return e
			}
		}
		result, e = commitWords(ctx, q, u, req)
		if e != nil || req.OperationKey == "" {
			return e
		}
		raw, e := json.Marshal(result)
		if e != nil {
			return e
		}
		return q.InsertCaptureCommit(ctx, db.InsertCaptureCommitParams{UserID: u, OperationKey: req.OperationKey, CaptureID: req.CaptureID, RequestHash: hash, Response: raw})
	})
	return
}

func commitWords(ctx context.Context, q *db.Queries, u int64, req a.CommitRequest) (d.Commit, error) {
	id, ids, deck := req.CaptureID, req.WordIDs, req.DeckID
	c, e := q.LockCapture(ctx, db.LockCaptureParams{UserID: u, ID: id})
	if e != nil {
		return d.Commit{}, e
	}
	var target db.LockCaptureDeckRow
	if deck == nil {
		v, e := q.DefaultCaptureDeck(ctx, db.DefaultCaptureDeckParams{OwnerUserID: &u, Slug: fmt.Sprintf("user-%d-captured", u)})
		if e != nil {
			return d.Commit{}, e
		}
		target = db.LockCaptureDeckRow(v)
		if e = q.EnsureCaptureSettings(ctx, db.EnsureCaptureSettingsParams{UserID: u, DeckID: v.ID}); e != nil {
			return d.Commit{}, e
		}
	} else {
		target, e = q.LockCaptureDeck(ctx, db.LockCaptureDeckParams{OwnerUserID: &u, ID: *deck})
		if e != nil {
			return d.Commit{}, e
		}
	}
	n, e := q.MarkCapturedWords(ctx, db.MarkCapturedWordsParams{UserID: u, CaptureID: id, AddedDeckID: &target.ID, WordIds: ids})
	if e != nil {
		return d.Commit{}, e
	}
	if n != int64(len(ids)) {
		return d.Commit{}, d.ErrInvalid
	}
	added, e := q.AddCapturedWords(ctx, db.AddCapturedWordsParams{OwnerUserID: &u, ID: target.ID, CaptureID: id, WordIds: ids})
	if e != nil {
		return d.Commit{}, e
	}
	if added > 0 {
		target.ContentVersion, e = q.BumpCaptureDeck(ctx, db.BumpCaptureDeckParams{OwnerUserID: &u, ID: target.ID})
		if e != nil {
			return d.Commit{}, e
		}
	}
	result := d.Commit{DeckID: target.ID, Name: target.Name, Version: target.ContentVersion, Added: added}
	result.Capture, e = detail(ctx, q, c)
	return result, e
}
