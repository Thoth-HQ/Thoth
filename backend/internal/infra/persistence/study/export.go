package infrastudy

import (
	"context"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
)

func (r *ProgressRepository) ExportWords(ctx context.Context, userID int64, scope string) ([]domainstudy.ExportWord, error) {
	rows, err := r.queries.ExportWords(ctx, sqlcdb.ExportWordsParams{UserID: userID, Scope: scope})
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.ExportWord, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.ExportWord{
			WordID:            row.WordID,
			Lemma:             row.Lemma,
			Article:           row.Article,
			Pos:               row.POS,
			Plural:            row.Plural,
			EN:                row.EN,
			NL:                row.Nl,
			ExampleNL:         row.ExampleNl,
			ExampleEN:         row.ExampleEN,
			Status:            row.Status,
			IsFavorite:        row.IsFavorite,
			Reps:              row.Reps,
			Lapses:            row.Lapses,
			ConsecutiveLapses: row.ConsecutiveLapses,
			Note:              row.Note,
			UpdatedAt:         row.UpdatedAt.UTC(),
		}
	}
	return items, nil
}

func (r *ProgressRepository) ExportNotes(ctx context.Context, userID int64) ([]domainstudy.ExportNote, error) {
	rows, err := r.queries.ExportNotes(ctx, userID)
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.ExportNote, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.ExportNote{
			WordID:    row.WordID,
			Lemma:     row.Lemma,
			Article:   row.Article,
			EN:        row.EN,
			Note:      row.Note,
			UpdatedAt: row.UpdatedAt.UTC(),
		}
	}
	return items, nil
}

func (r *ProgressRepository) ExportSentences(ctx context.Context, userID int64) ([]domainstudy.ExportSentence, error) {
	rows, err := r.queries.ExportSentences(ctx, userID)
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.ExportSentence, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.ExportSentence{
			ID:         row.ID,
			WordID:     row.WordID,
			NL:         row.Nl,
			EN:         row.EN,
			SourceType: row.SourceType,
			CreatedAt:  row.CreatedAt.UTC(),
		}
	}
	return items, nil
}
