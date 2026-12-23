package infraadmin

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"thoth/backend/internal/application/admin"
	"thoth/backend/internal/db/starter"
)

func (r *Repository) SeedStarter(ctx context.Context, onlyIfEmpty bool) (applicationadmin.StarterSeedResult, error) {
	ds, err := starter.Load()
	if err != nil {
		return applicationadmin.StarterSeedResult{}, err
	}
	if err := starter.Validate(ds); err != nil {
		return applicationadmin.StarterSeedResult{}, err
	}

	d := ds.Deck
	result := applicationadmin.StarterSeedResult{Slug: d.Slug}
	err = pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SET LOCAL statement_timeout = '60000'; SET LOCAL lock_timeout = '15000';
			SELECT pg_advisory_xact_lock(hashtext('thoth.starter_seed'))`); err != nil {
			return err
		}
		if onlyIfEmpty {
			err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM decks WHERE is_public = TRUE)`).Scan(&result.Skipped)
			if err != nil || result.Skipped {
				return err
			}
		}

		// A slug collision must never publish an existing private deck.
		err := tx.QueryRow(ctx, `INSERT INTO decks (slug, name, description, series, level, source_type, is_public, owner_user_id)
			VALUES ($1, $2, $3, $4, $5, $6, TRUE, NULL)
			ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
				series = EXCLUDED.series, level = EXCLUDED.level, source_type = EXCLUDED.source_type
			WHERE decks.is_public AND decks.owner_user_id IS NULL
			RETURNING id`, d.Slug, d.Name, d.Description, d.Series, d.Level, d.SourceType).Scan(&result.DeckID)
		if err != nil {
			return fmt.Errorf("upsert public deck %q: %w", d.Slug, err)
		}
		return insertStarterContent(ctx, tx, ds, &result)
	})
	if err != nil {
		return applicationadmin.StarterSeedResult{}, err
	}
	return result, nil
}

func insertStarterContent(ctx context.Context, tx pgx.Tx, ds starter.Dataset, result *applicationadmin.StarterSeedResult) error {
	batch := &pgx.Batch{}
	queue := func(count *int64, sql string, args ...any) {
		batch.Queue(sql, args...).Exec(func(tag pgconn.CommandTag) error {
			*count += tag.RowsAffected()
			return nil
		})
	}
	for i, w := range ds.Words {
		queue(&result.WordsInserted, `INSERT INTO words (
			lemma, syllables, variants, is_reflexive, ipa, pos, poses, article, plural,
			conjugations, senses, examples, collocations, derivatives, morphology, synonyms, audio_word_url)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
			ON CONFLICT (lemma) DO NOTHING`,
			w.Lemma, w.Syllables, w.Variants, w.IsReflexive, w.IPA, w.POS, w.Poses, w.Article, w.Plural,
			w.Conjugations, w.Senses, w.Examples, w.Collocations, w.Derivatives, w.Morphology, w.Synonyms, w.AudioWordURL)
		queue(&result.DeckWordsLinked, `INSERT INTO deck_words (deck_id, word_id, sort_order, section)
			VALUES ($1, (SELECT id FROM words WHERE lemma = $2), $3, $4)
			ON CONFLICT (deck_id, word_id) DO UPDATE SET sort_order = EXCLUDED.sort_order, section = EXCLUDED.section
			WHERE deck_words.sort_order IS DISTINCT FROM EXCLUDED.sort_order
			   OR deck_words.section IS DISTINCT FROM EXCLUDED.section`, result.DeckID, w.Lemma, i+1, w.Section)
	}
	queue(&result.DictEntries, `INSERT INTO dict_entries (lemma, ipa, pos, article, en_meaning, entries)
		SELECT lemma, ipa, pos, article, en_meaning, entries FROM jsonb_populate_recordset(NULL::dict_entries, $1)
		ON CONFLICT (lemma) DO NOTHING`, ds.DictEntries)
	queue(&result.DictForms, `INSERT INTO dict_forms (form, lemma)
		SELECT form, lemma FROM jsonb_populate_recordset(NULL::dict_forms, $1)
		ON CONFLICT (form, lemma) DO NOTHING`, ds.DictForms)
	queue(&result.CorpusSentences, `INSERT INTO corpus_sentences (nl, en, source, register, word_count, quality_score)
		SELECT nl, en, source, register, word_count, quality_score FROM jsonb_populate_recordset(NULL::corpus_sentences, $1)
		ON CONFLICT (nl) DO NOTHING`, ds.CorpusSentences)
	return tx.SendBatch(ctx, batch).Close()
}
