package infracorpus

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/corpus"
	"thoth/backend/internal/infra/persistence"
)

type Repository struct {
	queries *sqlcdb.Queries
}

var _ domaincorpus.Repository = (*Repository)(nil)

func New(db sqlcdb.DBTX) *Repository {
	return &Repository{queries: sqlcdb.New(db)}
}

func (r *Repository) FindWordCorpusContext(ctx context.Context, id int64) (domaincorpus.WordContext, error) {
	return decodeWord(r.queries.FindWordCorpusContext(ctx, id))
}

func (r *Repository) FindCorpusLemmaContext(ctx context.Context, lemma string) (domaincorpus.WordContext, error) {
	row, err := r.queries.FindCorpusLemmaContext(ctx, lemma)
	return decodeWord(sqlcdb.FindWordCorpusContextRow(row), err)
}

func decodeWord(row sqlcdb.FindWordCorpusContextRow, err error) (domaincorpus.WordContext, error) {
	if errors.Is(err, pgx.ErrNoRows) {
		return domaincorpus.WordContext{}, domaincorpus.ErrNotFound
	}
	if err != nil {
		return domaincorpus.WordContext{}, err
	}
	word := domaincorpus.WordContext{ID: row.ID, Lemma: row.Lemma}
	if row.Plural != nil {
		word.Plural = *row.Plural
	}
	if err := json.Unmarshal(row.Variants, &word.Variants); err != nil {
		return domaincorpus.WordContext{}, fmt.Errorf("decode words.variants: %w", err)
	}
	if row.Conjugations != nil {
		var c struct {
			IsSeparable    bool   `json:"is_separable"`
			PresentSG      string `json:"present_sg"`
			PastSG         string `json:"past_sg"`
			PastPL         string `json:"past_pl"`
			PastParticiple string `json:"past_participle"`
		}
		if err := json.Unmarshal(row.Conjugations, &c); err != nil {
			return domaincorpus.WordContext{}, fmt.Errorf("decode words.conjugations: %w", err)
		}
		word.Conjugations = domaincorpus.Conjugations(c)
	}
	var examples []struct{ NL string }
	if err := json.Unmarshal(row.Examples, &examples); err != nil {
		return domaincorpus.WordContext{}, fmt.Errorf("decode words.examples: %w", err)
	}
	for _, example := range examples {
		word.Examples = append(word.Examples, example.NL)
	}
	return word, nil
}

func (r *Repository) ListWordFormsForLemma(ctx context.Context, lemma string) ([]string, error) {
	return r.queries.ListWordFormsForLemma(ctx, lemma)
}

// ANY(NULL) would also exclude sentences when no static examples exist.
func exclusions(nl []string) []string {
	if nl == nil {
		return []string{}
	}
	return nl
}

func (r *Repository) SearchCorpusFTS(ctx context.Context, query string, f domaincorpus.Filter) ([]domaincorpus.Sentence, error) {
	rows, err := r.queries.SearchCorpusFTS(ctx, sqlcdb.SearchCorpusFTSParams{
		TsQuery: query, Register: string(f.Register), ExcludeNl: exclusions(f.ExcludeNL),
		BoostPattern: f.BoostPattern, MustPattern: f.MustPattern,
		PageLimit: infrapersistence.Count(f.Limit), PageOffset: infrapersistence.Count(f.Offset),
	})
	if err != nil {
		return nil, err
	}
	items := make([]domaincorpus.Sentence, len(rows))
	for i, row := range rows {
		items[i] = sentence(row)
	}
	return items, nil
}

func (r *Repository) SearchCorpusTrigram(ctx context.Context, pattern string, f domaincorpus.Filter) ([]domaincorpus.Sentence, error) {
	rows, err := r.queries.SearchCorpusTrigram(ctx, sqlcdb.SearchCorpusTrigramParams{
		LikePattern: pattern, Register: string(f.Register), ExcludeNl: exclusions(f.ExcludeNL),
		BoostPattern: f.BoostPattern, MustPattern: f.MustPattern,
		PageLimit: infrapersistence.Count(f.Limit), PageOffset: infrapersistence.Count(f.Offset),
	})
	if err != nil {
		return nil, err
	}
	items := make([]domaincorpus.Sentence, len(rows))
	for i, row := range rows {
		items[i] = sentence(sqlcdb.SearchCorpusFTSRow(row))
	}
	return items, nil
}

func sentence(row sqlcdb.SearchCorpusFTSRow) domaincorpus.Sentence {
	return domaincorpus.Sentence{
		ID: row.ID, NL: row.Nl, EN: row.EN, Register: domaincorpus.Register(row.Register), WordCount: int(row.WordCount),
	}
}
