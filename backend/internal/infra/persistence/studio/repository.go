package infrapersistencestudio

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
)

type Repository struct {
	pool *pgxpool.Pool
	q    *db.Queries
}

func New(pool *pgxpool.Pool) *Repository { return &Repository{pool, db.New(pool)} }
func missing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return domainstudy.ErrNotFound
	}
	return err
}

func item(row db.GetStudioRow) d.Item {
	m := row.StudioMediaItem
	return d.Item{ID: m.ID, Source: m.Source, ExternalID: m.ExternalID, Channel: m.Channel, Title: m.Title, URL: m.URL, PublishedAt: m.PublishedAt, DurationSec: m.DurationSec, YouTubeID: m.YoutubeID, Summary: m.Summary, Progress: d.Progress{Status: row.Status, ProgressSec: row.ProgressSec, ScrollRatio: row.ScrollRatio}}
}

func (r *Repository) List(ctx context.Context, uid int64, f d.Filter) ([]d.Item, error) {
	rows, err := r.q.ListStudio(ctx, db.ListStudioParams{UserID: uid, Source: f.Source, Channel: f.Channel, MonthStart: f.MonthStart, MonthEnd: f.MonthEnd, Status: f.Status, Search: f.Search, BeforeTime: f.BeforeTime, BeforeID: f.BeforeID, PageSize: f.Limit + 1})
	if err != nil {
		return nil, err
	}
	items := make([]d.Item, len(rows))
	for i, row := range rows {
		items[i] = item(db.GetStudioRow(row))
	}
	return items, nil
}

func (r *Repository) Get(ctx context.Context, uid, id int64) (d.Item, error) {
	row, err := r.q.GetStudio(ctx, db.GetStudioParams{UserID: uid, ID: id})
	return item(row), missing(err)
}

func (r *Repository) Save(ctx context.Context, m d.Item) (int64, error) {
	return r.q.SaveStudio(ctx, db.SaveStudioParams{Source: m.Source, ExternalID: m.ExternalID, Channel: m.Channel, Title: m.Title, URL: m.URL, PublishedAt: m.PublishedAt, DurationSec: m.DurationSec, YoutubeID: m.YouTubeID, Summary: m.Summary})
}

func (r *Repository) SetProgress(ctx context.Context, uid, id int64, p d.Progress) (time.Time, error) {
	t, err := r.q.SetStudioProgress(ctx, db.SetStudioProgressParams{UserID: uid, MediaItemID: id, Status: p.Status, ProgressSec: p.ProgressSec, ScrollRatio: p.ScrollRatio})
	return t, missing(err)
}

func (r *Repository) Highlights(ctx context.Context, uid int64) ([]d.Highlight, error) {
	rows, err := r.q.StudioHighlights(ctx, uid)
	if err != nil {
		return nil, err
	}
	out := make([]d.Highlight, len(rows))
	for i, row := range rows {
		out[i] = d.Highlight(row)
	}
	return out, nil
}
