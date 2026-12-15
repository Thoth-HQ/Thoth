package infradictionary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/dictionary"
)

type Repository struct {
	queries *sqlcdb.Queries
}

var _ domaindictionary.Repository = (*Repository)(nil)

func New(db sqlcdb.DBTX) *Repository {
	return &Repository{queries: sqlcdb.New(db)}
}

func (r *Repository) FindWordAudio(ctx context.Context, lemma string) (string, error) {
	url, err := r.queries.FindWordAudioByLemma(ctx, lemma)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", domaindictionary.ErrNotFound
	}
	return url, err
}

func (r *Repository) LookupToken(ctx context.Context, primary, fallback string) (domaindictionary.Entry, error) {
	row, err := r.queries.LookupToken(ctx, sqlcdb.LookupTokenParams{Token: primary, Fallback: fallback})
	if errors.Is(err, pgx.ErrNoRows) {
		return domaindictionary.Entry{}, domaindictionary.ErrNotFound
	}
	if err != nil {
		return domaindictionary.Entry{}, err
	}
	entry := domaindictionary.Entry{
		Lemma: row.Lemma, InWords: row.WordID != nil, WordID: row.WordID, Article: row.Article,
		Plural: row.Plural, IPA: row.IPA, Pos: row.POS, AudioURL: row.AudioURL, Alternatives: row.Alternatives,
	}
	if row.Poses != nil {
		if err := json.Unmarshal(row.Poses, &entry.Poses); err != nil {
			return domaindictionary.Entry{}, fmt.Errorf("decode words.poses: %w", err)
		}
	}
	if row.Senses != nil {
		var senses []struct {
			Pos         string
			NL          string
			EN          string
			Article     *string
			IsReflexive *bool `json:"is_reflexive"`
		}
		if err := json.Unmarshal(row.Senses, &senses); err != nil {
			return domaindictionary.Entry{}, fmt.Errorf("decode words.senses: %w", err)
		}
		entry.Senses = make([]domaindictionary.WordSense, len(senses))
		for i, sense := range senses {
			entry.Senses[i] = domaindictionary.WordSense(sense)
		}
	}
	if row.Entries != nil {
		if err := json.Unmarshal(row.Entries, &entry.Entries); err != nil {
			return domaindictionary.Entry{}, fmt.Errorf("decode dict_entries.entries: %w", err)
		}
	}
	return entry, nil
}
