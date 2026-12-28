package infrastudy

import (
	"context"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
)

func (r *ProgressRepository) ExportSnapshot(ctx context.Context, userID int64, scope string) (domainstudy.ExportSnapshot, error) {
	var result domainstudy.ExportSnapshot
	opts := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(ctx, r.pool, opts, func(tx pgx.Tx) error {
		var err error
		result, err = readExport(ctx, r.queries.WithTx(tx), userID, scope)
		return err
	})
	return result, err
}

func readExport(ctx context.Context, q *sqlcdb.Queries, userID int64, scope string) (domainstudy.ExportSnapshot, error) {
	var result domainstudy.ExportSnapshot
	var err error
	if scope != "notes" && scope != "sentences" {
		result.Words, err = exportWords(ctx, q, userID, scope)
		if err != nil {
			return domainstudy.ExportSnapshot{}, err
		}
	}
	if scope == "all" || scope == "notes" {
		result.Notes, err = exportNotes(ctx, q, userID)
		if err != nil {
			return domainstudy.ExportSnapshot{}, err
		}
	}
	if scope == "all" || scope == "sentences" {
		result.Sentences, err = exportSentences(ctx, q, userID)
		if err != nil {
			return domainstudy.ExportSnapshot{}, err
		}
	}
	const limit = 10000
	result.Truncated = len(result.Words) > limit || len(result.Notes) > limit || len(result.Sentences) > limit
	result.Words = result.Words[:min(limit, len(result.Words))]
	result.Notes = result.Notes[:min(limit, len(result.Notes))]
	result.Sentences = result.Sentences[:min(limit, len(result.Sentences))]
	return result, nil
}

func exportWords(ctx context.Context, q *sqlcdb.Queries, userID int64, scope string) ([]domainstudy.ExportWord, error) {
	rows, err := q.ExportWords(ctx, sqlcdb.ExportWordsParams{UserID: userID, Scope: scope})
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.ExportWord, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.ExportWord{
			WordID:     row.WordID,
			Lemma:      row.Lemma,
			Article:    row.Article,
			Pos:        row.POS,
			Plural:     row.Plural,
			EN:         row.EN,
			ZH:         row.ZH,
			NL:         row.Nl,
			ExampleNL:  row.ExampleNl,
			ExampleEN:  row.ExampleEN,
			ExampleZH:  row.ExampleZH,
			Status:     row.Status,
			IsFavorite: row.IsFavorite,
			Reps:       row.Reps,
			Lapses:     row.Lapses,
			Note:       row.Note,
			UpdatedAt:  row.UpdatedAt.UTC(),
		}
	}
	return items, nil
}

func exportNotes(ctx context.Context, q *sqlcdb.Queries, userID int64) ([]domainstudy.ExportNote, error) {
	rows, err := q.ExportNotes(ctx, userID)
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
			ZH:        row.ZH,
			Note:      row.Note,
			UpdatedAt: row.UpdatedAt.UTC(),
		}
	}
	return items, nil
}

func exportSentences(ctx context.Context, q *sqlcdb.Queries, userID int64) ([]domainstudy.ExportSentence, error) {
	rows, err := q.ExportSentences(ctx, userID)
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
			ZH:         row.ZH,
			SourceType: row.SourceType, SourceTitle: row.SourceTitle, SourceURL: row.SourceURL,
			CreatedAt: row.CreatedAt.UTC(),
		}
	}
	return items, nil
}
