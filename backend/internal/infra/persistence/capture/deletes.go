package infrapersistencecapture

import (
	"context"

	a "thoth/backend/internal/application/capture"
	db "thoth/backend/internal/db/sqlc"
)

func (r *Repository) Delete(ctx context.Context, u, id int64) (item a.PendingDelete, err error) {
	err = r.transaction(ctx, func(q *db.Queries) error {
		path, e := q.DeleteCapture(ctx, db.DeleteCaptureParams{UserID: u, ID: id})
		if e != nil {
			return e
		}
		if e = q.DeleteCaptureCommits(ctx, db.DeleteCaptureCommitsParams{UserID: u, CaptureID: id}); e != nil {
			return e
		}
		item.UserID, item.ImagePath = u, path
		item.ID, e = q.EnqueueCaptureDelete(ctx, db.EnqueueCaptureDeleteParams{UserID: u, ImagePath: path})
		return e
	})
	return
}

func (r *Repository) EnqueueDelete(ctx context.Context, u int64, path string) error {
	_, err := r.q.EnqueueCaptureDelete(ctx, db.EnqueueCaptureDeleteParams{UserID: u, ImagePath: path})
	return err
}

func (r *Repository) PendingDeletes(ctx context.Context, after int64) ([]a.PendingDelete, error) {
	rows, err := r.q.ListPendingCaptureDeletes(ctx, after)
	items := make([]a.PendingDelete, len(rows))
	for i, row := range rows {
		items[i] = a.PendingDelete(row)
	}
	return items, err
}

func (r *Repository) FinishDelete(ctx context.Context, u, id int64) error {
	return r.q.FinishCaptureDelete(ctx, db.FinishCaptureDeleteParams{UserID: u, ID: id})
}
