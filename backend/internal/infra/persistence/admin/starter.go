package infraadmin

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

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
		if err := insertStarterContent(ctx, tx, ds, &result); err != nil || onlyIfEmpty {
			return err
		}
		return backfillStarter(ctx, tx, ds, result.DeckID)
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

// Match by Dutch content so reordered entries and unrelated senses are safe.
func mergeTranslations(dst, src map[string]any) bool {
	changed := false
	fill := func(d, s map[string]any, key string) {
		old, _ := d[key].(string)
		value, _ := s[key].(string)
		if strings.TrimSpace(old) == "" && value != "" {
			d[key] = value
			changed = true
		}
	}
	merge := func(d, s map[string]any, field, id string, keys ...string) {
		existing, _ := d[field].([]any)
		originals, _ := s[field].([]any)
		for _, v := range existing {
			entry, _ := v.(map[string]any)
			for _, original := range originals {
				ref, _ := original.(map[string]any)
				if key, ok := ref[id].(string); !ok || entry[id] != key {
					continue
				}
				for _, key := range keys {
					fill(entry, ref, key)
				}
				break
			}
		}
	}
	merge(dst, src, "senses", "nl", "zh")
	merge(dst, src, "examples", "nl", "zh")
	merge(dst, src, "collocations", "phrase", "zh")
	merge(dst, src, "derivatives", "word", "zh")
	merge(dst, src, "synonyms", "word", "zh", "nuance_zh")
	d, _ := dst["morphology"].(map[string]any)
	s, _ := src["morphology"].(map[string]any)
	if d != nil && s != nil {
		merge(d, s, "parts", "piece", "meaning_zh")
		if summary, ok := s["summary"].(string); ok && d["summary"] == summary {
			fill(d, s, "summary_zh")
		}
	}
	return changed
}

func backfillStarter(ctx context.Context, tx pgx.Tx, ds starter.Dataset, deckID int64) error {
	raw, err := json.Marshal(ds.Words)
	if err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `SELECT w.id, jsonb_build_object('senses',w.senses,'examples',w.examples,
		'collocations',w.collocations,'derivatives',w.derivatives,'morphology',w.morphology,'synonyms',w.synonyms), src
		FROM jsonb_array_elements($1::jsonb) src JOIN words w ON w.lemma=src->>'lemma'
		JOIN deck_words dw ON dw.word_id=w.id AND dw.deck_id=$2 ORDER BY w.id FOR UPDATE OF w`, raw, deckID)
	if err != nil {
		return err
	}
	defer rows.Close()
	batch := &pgx.Batch{}
	for rows.Next() {
		var id int64
		var dst, src map[string]any
		if err := rows.Scan(&id, &dst, &src); err != nil {
			return err
		}
		if mergeTranslations(dst, src) {
			batch.Queue(`UPDATE words SET senses=$2,examples=$3,collocations=$4,derivatives=$5,morphology=$6,synonyms=$7 WHERE id=$1`,
				id, dst["senses"], dst["examples"], dst["collocations"], dst["derivatives"], dst["morphology"], dst["synonyms"])
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if batch.Len() == 0 {
		return nil
	}
	batch.Queue(`UPDATE decks SET content_version=content_version+1 WHERE id=$1`, deckID)
	return tx.SendBatch(ctx, batch).Close()
}
