package infrastudy

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/persistence"
)

func (r *CatalogRepository) SpellingPractice(ctx context.Context, uid int64, limit int) ([]domainstudy.SpellingPracticeWord, error) {
	rows, err := r.queries.ListSpellingPracticeWords(ctx, sqlcdb.ListSpellingPracticeWordsParams{UserID: uid, SampleLimit: infrapersistence.Count(limit)})
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.SpellingPracticeWord, len(rows))
	for i, row := range rows {
		item := &items[i]
		*item = domainstudy.SpellingPracticeWord{
			WordID: row.WordID, Lemma: row.Lemma, Syllables: row.Syllables,
			Article: row.Article, POS: row.POS, EN: row.EN, ZH: row.ZH,
		}
		item.AudioWordURL = row.AudioWordURL
		if len(row.Variants) > 0 {
			if err := json.Unmarshal(row.Variants, &item.Variants); err != nil {
				return nil, err
			}
		}
		if item.Variants == nil {
			item.Variants = []string{}
		}
	}
	return items, nil
}

func (r *CatalogRepository) ArticlePractice(ctx context.Context, uid int64, limit int) ([]domainstudy.ArticlePracticeWord, error) {
	rows, err := r.queries.ListArticlePracticeWords(ctx, sqlcdb.ListArticlePracticeWordsParams{UserID: uid, SampleLimit: infrapersistence.Count(limit)})
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.ArticlePracticeWord, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.ArticlePracticeWord(row)
	}
	return items, nil
}

func preferences(row sqlcdb.GetUserPreferencesRow) domainstudy.Preferences {
	return domainstudy.Preferences{Language: row.Language, AutoPlay: row.AutoPlay, ArticleColors: row.ArticleColors,
		SyllableBreaks: row.SyllableBreaks, ReviewBatchSize: int(row.ReviewBatchSize)}
}

func (r *ProgressRepository) Preferences(ctx context.Context, uid int64) (domainstudy.Preferences, error) {
	row, err := r.queries.GetUserPreferences(ctx, uid)
	if errors.Is(err, pgx.ErrNoRows) {
		return domainstudy.Preferences{Language: "en", AutoPlay: "all", ArticleColors: true, SyllableBreaks: true}, nil
	}
	return preferences(row), err
}

func (r *ProgressRepository) UpdatePreferences(ctx context.Context, uid int64, p domainstudy.PreferencesPatch) (domainstudy.Preferences, error) {
	row, err := r.queries.UpsertUserPreferences(ctx, sqlcdb.UpsertUserPreferencesParams{
		UserID: uid, Language: p.Language, AutoPlay: p.AutoPlay, ArticleColors: p.ArticleColors,
		SyllableBreaks: p.SyllableBreaks, ReviewBatchSize: optionalInt32(p.ReviewBatchSize),
	})
	return preferences(sqlcdb.GetUserPreferencesRow(row)), err
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return domainstudy.ErrNotFound
	}
	return err
}

func (r *ProgressRepository) WordNote(ctx context.Context, uid, wordID int64) (domainstudy.WordNote, error) {
	row, err := r.queries.GetWordNote(ctx, sqlcdb.GetWordNoteParams{UserID: uid, WordID: wordID})
	return domainstudy.WordNote(row), notFound(err)
}

func (r *ProgressRepository) SetWordNote(ctx context.Context, uid, wordID int64, note string) (domainstudy.WordNote, error) {
	if note == "" {
		id, err := r.queries.DeleteWordNote(ctx, sqlcdb.DeleteWordNoteParams{UserID: uid, WordID: wordID})
		return domainstudy.WordNote{WordID: id}, notFound(err)
	}
	row, err := r.queries.UpsertWordNote(ctx, sqlcdb.UpsertWordNoteParams{UserID: uid, WordID: wordID, Note: note})
	return domainstudy.WordNote{WordID: row.WordID, Note: row.Note, UpdatedAt: &row.UpdatedAt}, notFound(err)
}

func (r *ProgressRepository) ListWordNotes(ctx context.Context, uid int64, page, limit int) ([]domainstudy.WordNoteItem, int, error) {
	total, err := r.queries.CountWordNotes(ctx, uid)
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.queries.ListWordNotes(ctx, sqlcdb.ListWordNotesParams{
		UserID: uid, PageOffset: int64((page - 1) * limit), PageSize: infrapersistence.Count(limit),
	})
	if err != nil {
		return nil, 0, err
	}
	items := make([]domainstudy.WordNoteItem, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.WordNoteItem(row)
	}
	return items, int(total), nil
}

func (r *ProgressRepository) ListWordNotesAfter(ctx context.Context, uid, afterID int64, limit int) ([]domainstudy.WordNoteItem, int, error) {
	total, err := r.queries.CountWordNotes(ctx, uid)
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.queries.ListWordNotesAfter(ctx, sqlcdb.ListWordNotesAfterParams{
		UserID: uid, AfterID: afterID, PageSize: infrapersistence.Count(limit),
	})
	if err != nil {
		return nil, 0, err
	}
	items := make([]domainstudy.WordNoteItem, len(rows))
	for i, row := range rows {
		items[i] = domainstudy.WordNoteItem(row)
	}
	return items, int(total), nil
}

func favoriteExample(row sqlcdb.ListFavoriteExamplesRow) (domainstudy.FavoriteExample, error) {
	item := domainstudy.FavoriteExample{ID: row.ID, CreatedAt: row.CreatedAt,
		FavoriteExampleInput: domainstudy.FavoriteExampleInput{WordID: row.WordID, NL: row.Nl,
			EN: row.EN, ZH: row.ZH, AudioURL: row.AudioURL, SourceType: row.SourceType, SourceTitle: row.SourceTitle, SourceURL: row.SourceURL}}
	err := json.Unmarshal(row.TargetForms, &item.TargetForms)
	return item, err
}

func (r *ProgressRepository) ListFavoriteExamples(ctx context.Context, uid int64, page, limit int) ([]domainstudy.FavoriteExample, int, error) {
	total, err := r.queries.CountFavoriteExamples(ctx, uid)
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.queries.ListFavoriteExamples(ctx, sqlcdb.ListFavoriteExamplesParams{
		UserID: uid, PageOffset: int64((page - 1) * limit), PageSize: infrapersistence.Count(limit),
	})
	if err != nil {
		return nil, 0, err
	}
	items := make([]domainstudy.FavoriteExample, len(rows))
	for i, row := range rows {
		items[i], err = favoriteExample(row)
		if err != nil {
			return nil, 0, err
		}
	}
	return items, int(total), nil
}

func (r *ProgressRepository) ListFavoriteExamplesAfter(ctx context.Context, uid, afterID int64, limit int) ([]domainstudy.FavoriteExample, int, error) {
	total, err := r.queries.CountFavoriteExamples(ctx, uid)
	if err != nil {
		return nil, 0, err
	}
	rows, err := r.queries.ListFavoriteExamplesAfter(ctx, sqlcdb.ListFavoriteExamplesAfterParams{
		UserID: uid, AfterID: afterID, PageSize: infrapersistence.Count(limit),
	})
	if err != nil {
		return nil, 0, err
	}
	items := make([]domainstudy.FavoriteExample, len(rows))
	for i, row := range rows {
		items[i], err = favoriteExample(sqlcdb.ListFavoriteExamplesRow(row))
		if err != nil {
			return nil, 0, err
		}
	}
	return items, int(total), nil
}

func (r *ProgressRepository) SaveFavoriteExample(ctx context.Context, uid int64, in domainstudy.FavoriteExampleInput) (domainstudy.FavoriteExample, bool, error) {
	if in.TargetForms == nil {
		in.TargetForms = []string{}
	}
	forms, err := json.Marshal(in.TargetForms)
	if err != nil {
		return domainstudy.FavoriteExample{}, false, err
	}
	row, err := r.queries.UpsertFavoriteExample(ctx, sqlcdb.UpsertFavoriteExampleParams{
		UserID: uid, WordID: in.WordID, Nl: in.NL, EN: in.EN, ZH: in.ZH, AudioURL: in.AudioURL, SourceType: in.SourceType, SourceTitle: in.SourceTitle, SourceURL: in.SourceURL, TargetForms: forms,
	})
	if err != nil {
		return domainstudy.FavoriteExample{}, false, notFound(err)
	}
	return domainstudy.FavoriteExample{ID: row.ID, CreatedAt: row.CreatedAt, FavoriteExampleInput: in}, row.Created, nil
}

func (r *ProgressRepository) DeleteFavoriteExample(ctx context.Context, uid, id int64) error {
	_, err := r.queries.DeleteFavoriteExample(ctx, sqlcdb.DeleteFavoriteExampleParams{ID: id, UserID: uid})
	return notFound(err)
}

func (r *ProgressRepository) FinishSprint(ctx context.Context, op domainstudy.Operation, total, correct int) (bool, error) {
	if op.DurationMS == nil || op.OperationKey == "" {
		return false, domainstudy.ErrInvalidInput
	}
	if err := domainstudy.ValidateSprintFinish(total, correct, *op.DurationMS); err != nil {
		return false, err
	}
	input := sqlcdb.InsertSprintSessionParams{UserID: op.UserID, OperationKey: op.OperationKey,
		Total: infrapersistence.Count(total), Correct: infrapersistence.Count(correct), DurationMs: infrapersistence.Count(*op.DurationMS)}
	var replay bool
	err := r.transaction(ctx, func(q *sqlcdb.Queries) error {
		if err := q.LockIdempotencyKey(ctx, sqlcdb.LockIdempotencyKeyParams{UserID: op.UserID, OperationKey: op.OperationKey}); err != nil {
			return err
		}
		r.accept(&op)
		input.CreatedAt = op.OccurredAt
		if err := q.DeleteExpiredSprintSession(ctx, sqlcdb.DeleteExpiredSprintSessionParams{UserID: op.UserID, OperationKey: op.OperationKey, CreatedAt: input.CreatedAt.Add(-replayTTL)}); err != nil {
			return err
		}
		inserted, err := q.InsertSprintSession(ctx, input)
		if err != nil {
			return err
		}
		if inserted == 1 {
			return addCheckin(ctx, q, op, 0, 0)
		}
		saved, err := q.FindSprintSession(ctx, sqlcdb.FindSprintSessionParams{UserID: op.UserID, OperationKey: op.OperationKey})
		if err != nil {
			return err
		}
		if saved.Total != input.Total || saved.Correct != input.Correct || saved.DurationMs != input.DurationMs {
			return domainstudy.ErrConflict
		}
		replay = true
		return nil
	})
	return replay, err
}

type verbConjugation struct {
	IsSeparable    bool   `json:"is_separable"`
	Auxiliary      string `json:"auxiliary"`
	PresentSG      string `json:"present_sg"`
	PastSG         string `json:"past_sg"`
	PastPL         string `json:"past_pl"`
	PastParticiple string `json:"past_participle"`
}

func (r *CatalogRepository) VerbPractice(ctx context.Context, uid int64, limit int) ([]domainstudy.VerbPracticeWord, error) {
	rows, err := r.queries.ListVerbPracticeWords(ctx, sqlcdb.ListVerbPracticeWordsParams{UserID: uid, SampleLimit: infrapersistence.Count(limit)})
	if err != nil {
		return nil, err
	}
	items := make([]domainstudy.VerbPracticeWord, len(rows))
	for i, row := range rows {
		var forms verbConjugation
		if err := json.Unmarshal(row.Conjugations, &forms); err != nil {
			return nil, err
		}
		if forms.Auxiliary == "" {
			forms.Auxiliary = "hebben"
		}
		items[i] = domainstudy.VerbPracticeWord{
			WordID: row.WordID, Lemma: row.Lemma, Syllables: row.Syllables, IsReflexive: row.IsReflexive,
			EN: row.EN, ZH: row.ZH, AudioWordURL: row.AudioWordURL, Conjugations: domainstudy.VerbConjugation(forms),
		}
	}
	return items, nil
}
