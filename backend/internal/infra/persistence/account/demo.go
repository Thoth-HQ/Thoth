package infraaccount

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/domain/srs"
)

type DemoStore struct {
	pool    *pgxpool.Pool
	queries *sqlcdb.Queries
	engine  *domainsrs.Engine
	loc     *time.Location
}

func NewDemo(pool *pgxpool.Pool, engine *domainsrs.Engine, loc *time.Location) *DemoStore {
	if loc == nil {
		loc = time.UTC
	}
	return &DemoStore{pool: pool, queries: sqlcdb.New(pool), engine: engine, loc: loc}
}

func (s *DemoStore) EnsureDemoUser(ctx context.Context, email, passwordHash, displayName string) (domainaccount.User, error) {
	var user domainaccount.User
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('thoth.demo.bootstrap'))`); err != nil {
			return err
		}
		q := sqlcdb.New(tx)
		count, err := q.CountNonDemoUsers(ctx)
		if err != nil {
			return err
		}
		if count != 0 {
			return domainaccount.ErrDemoIsolation
		}
		row, err := q.FindDemoUser(ctx)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			err = q.InsertDemoUser(ctx, sqlcdb.InsertDemoUserParams{Email: email, PasswordHash: passwordHash, DisplayName: displayName})
		case err != nil:
			return err
		case row.Email != email:
			err = q.UpdateDemoEmail(ctx, email)
		default:
			user = domainaccount.User(row)
			return nil
		}
		if err != nil {
			return err
		}
		row, err = q.FindDemoUser(ctx)
		user = domainaccount.User(row)
		return err
	})
	return user, err
}

func (s *DemoStore) CountNonDemoUsers(ctx context.Context) (int64, error) {
	return s.queries.CountNonDemoUsers(ctx)
}

func (s *DemoStore) FindDemoUser(ctx context.Context) (domainaccount.User, error) {
	row, err := s.queries.FindDemoUser(ctx)
	return domainaccount.User(row), accountError(err)
}

func (s *DemoStore) GetDemoSessionVersion(ctx context.Context, id int64) (int32, error) {
	v, err := s.queries.GetDemoSessionVersion(ctx, id)
	return v, accountError(err)
}

func (s *DemoStore) HasDemoProgress(ctx context.Context, id int64) (bool, error) {
	var found bool
	err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM user_progress WHERE user_id=$1)`, id).Scan(&found)
	return found, err
}

type demoWord struct {
	id          int64
	lemma       string
	article     string
	hasConj     bool
	isSeparable bool
	examplesRaw json.RawMessage
}

type demoExample struct {
	NL          string   `json:"nl"`
	EN          string   `json:"en"`
	ZH          string   `json:"zh,omitempty"`
	TargetForms []string `json:"target_forms"`
	AudioURL    *string  `json:"audio_url"`
}

func (s *DemoStore) ResetDemo(ctx context.Context, userID int64, now time.Time) (int32, error) {
	now = now.UTC()
	var version int32
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := sqlcdb.New(tx)
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('thoth.demo.reset'), hashtext($1::bigint::text))`, userID); err != nil {
			return err
		}
		if err := q.LockUserDeckSettings(ctx, userID); err != nil {
			return err
		}
		v, err := q.BumpDemoSessionAndLearnVersion(ctx, userID)
		if errors.Is(err, pgx.ErrNoRows) {
			return domainaccount.ErrDemoForbidden
		}
		version = v
		if err != nil {
			return err
		}
		// Remove only the demo user's records across user-owned tables.
		for _, stmt := range []string{
			`DELETE FROM review_logs WHERE user_id = $1`,
			`DELETE FROM study_operations WHERE user_id = $1`,
			`DELETE FROM sprint_sessions WHERE user_id = $1`,
			`DELETE FROM daily_checkins WHERE user_id = $1`,
			`DELETE FROM user_word_notes WHERE user_id = $1`,
			`DELETE FROM user_favorite_examples WHERE user_id = $1`,
			`DELETE FROM capture_daily_usage WHERE user_id = $1`,
			`DELETE FROM user_studio_progress WHERE user_id = $1`,
			`DELETE FROM user_progress WHERE user_id = $1`,
			`DELETE FROM user_deck_settings WHERE user_id = $1`,
			`DELETE FROM user_preferences WHERE user_id = $1`,
			`DELETE FROM decks WHERE owner_user_id = $1 AND is_public = FALSE`,
		} {
			if _, err := tx.Exec(ctx, stmt, userID); err != nil {
				return err
			}
		}

		if _, err := tx.Exec(ctx, `INSERT INTO user_preferences (user_id, auto_play, article_colors, syllable_breaks, review_batch_size, language, updated_at)
			VALUES ($1, 'all', TRUE, TRUE, 0, 'en', $2)`, userID, now); err != nil {
			return err
		}

		var deckID int64
		var deckWordsCount int
		err = tx.QueryRow(ctx, `SELECT d.id, count(dw.word_id)::int AS word_cnt
			FROM decks d LEFT JOIN deck_words dw ON dw.deck_id = d.id
			WHERE d.is_public = TRUE
			GROUP BY d.id
			ORDER BY (d.slug = 'dutch-essentials' AND count(dw.word_id) > 0) DESC,
			         (d.slug = 'dutch-general' AND count(dw.word_id) >= 10) DESC,
			         count(dw.word_id) DESC, d.id
			LIMIT 1`).Scan(&deckID, &deckWordsCount)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO user_deck_settings (user_id, deck_id, daily_new_limit, is_active, hide_article_before_answer, updated_at)
			VALUES ($1, $2, 20, TRUE, FALSE, $3)`, userID, deckID, now); err != nil {
			return err
		}

		reserve := max(1, min(10, deckWordsCount/2))
		rows, err := tx.Query(ctx, `WITH reserved AS (
				SELECT word_id FROM deck_words WHERE deck_id = $1 ORDER BY sort_order, word_id LIMIT $2
			)
			SELECT w.id, w.lemma, COALESCE(w.article, ''),
			       (w.conjugations IS NOT NULL), COALESCE((w.conjugations->>'is_separable') = 'true', FALSE),
			       COALESCE(w.examples, '[]'::jsonb)
			FROM words w
			WHERE EXISTS (
				SELECT 1 FROM deck_words dw JOIN decks d ON d.id = dw.deck_id
				WHERE dw.word_id = w.id AND d.is_public = TRUE
			)
			  AND NOT EXISTS (SELECT 1 FROM reserved r WHERE r.word_id = w.id)
			ORDER BY
				(jsonb_array_length(COALESCE(w.examples, '[]'::jsonb)) > 0) DESC,
				(w.conjugations IS NOT NULL) DESC,
				(w.article IN ('de', 'het')) DESC,
				w.id
			LIMIT 24`, deckID, reserve)
		if err != nil {
			return err
		}
		var words []demoWord
		for rows.Next() {
			var w demoWord
			if err := rows.Scan(&w.id, &w.lemma, &w.article, &w.hasConj, &w.isSeparable, &w.examplesRaw); err != nil {
				rows.Close()
				return err
			}
			words = append(words, w)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		if err := s.seedProgress(ctx, tx, userID, words, now); err != nil {
			return err
		}
		if err := s.seedCheckins(ctx, tx, userID, now); err != nil {
			return err
		}
		if err := s.seedSentences(ctx, tx, userID, words, now); err != nil {
			return err
		}
		return s.seedNotes(ctx, tx, userID, words, now)
	})
	return version, err
}

func (s *DemoStore) seedProgress(ctx context.Context, tx pgx.Tx, userID int64, words []demoWord, now time.Time) error {
	masteredCount := 0
	switch {
	case len(words) >= 8:
		masteredCount = 2
	case len(words) >= 3:
		masteredCount = 1
	}
	learnedCount := min(6, len(words)-masteredCount)
	for i := range learnedCount {
		w := words[i]
		fav := i < 3
		gradTime := now.Add(-240 * time.Hour)
		card, err := s.engine.Graduate(gradTime, false)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO user_progress
			(user_id, word_id, status, is_favorite, fsrs_card, due_at, reps, lapses, last_review_at, sync_seq, updated_at,schedule_version)
			VALUES ($1, $2, 'learned', $3, $4, $5, $6, $7, $8, nextval('user_progress_sync_seq'), $9,1)`,
			userID, w.id, fav, card.CardJSON, card.DueAt, card.Reps, card.Lapses, gradTime, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO review_logs (user_id, word_id, mode, rating, reviewed_at, duration_ms)
				VALUES ($1, $2, 'learn', $3, $4, 2400)`, userID, w.id, string(card.Rating), gradTime); err != nil {
			return err
		}
	}

	for i := learnedCount; i < learnedCount+masteredCount; i++ {
		w := words[i]
		gradTime := now.Add(-72 * time.Hour)
		card, err := s.engine.Graduate(gradTime, false)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO user_progress
			(user_id, word_id, status, is_favorite, fsrs_card, due_at, reps, lapses, last_review_at, sync_seq, updated_at,schedule_version)
			VALUES ($1, $2, 'mastered', FALSE, $3, $4, $5, $6, $7, nextval('user_progress_sync_seq'), $8,1)`,
			userID, w.id, card.CardJSON, card.DueAt, card.Reps, card.Lapses, gradTime, now); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO review_logs (user_id, word_id, mode, rating, reviewed_at, duration_ms)
			VALUES ($1, $2, 'learn', $3, $4, 1800)`, userID, w.id, string(card.Rating), gradTime); err != nil {
			return err
		}
	}
	return nil
}

func (s *DemoStore) seedCheckins(ctx context.Context, tx pgx.Tx, userID int64, now time.Time) error {
	local := now.In(s.loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	entries := []struct {
		offsetDays, learned, reviewed, seconds int
	}{
		{1, 6, 12, 540},
		{2, 8, 9, 620},
		{3, 5, 14, 480},
		{4, 7, 10, 510},
		{7, 6, 8, 420},
		{8, 9, 11, 690},
		{10, 4, 7, 360},
		{12, 10, 15, 780},
		{15, 5, 9, 440},
	}
	for _, e := range entries {
		var day pgtype.Date
		if err := day.Scan(today.AddDate(0, 0, -e.offsetDays).Format(time.DateOnly)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO daily_checkins (user_id, checkin_date, learned_count, reviewed_count, study_seconds)
			VALUES ($1, $2, $3, $4, $5)`, userID, day, e.learned, e.reviewed, e.seconds); err != nil {
			return err
		}
	}
	return nil
}

func (s *DemoStore) seedSentences(ctx context.Context, tx pgx.Tx, userID int64, words []demoWord, now time.Time) error {
	seen := map[string]bool{}
	inserted := 0
	insert := func(wordID int64, nl, en, zh string, forms []string, audioURL *string) error {
		nl = strings.TrimSpace(nl)
		if nl == "" || seen[nl] || inserted >= 3 {
			return nil
		}
		if len(forms) == 0 {
			return nil
		}
		rawForms, err := json.Marshal(forms)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO user_favorite_examples
			(user_id, word_id, nl, en, audio_url, source_type, target_forms, created_at, zh)
			VALUES ($1, $2, $3, $4, $5, 'word_example', $6, $7, $8)
			ON CONFLICT (user_id, nl) DO NOTHING`,
			userID, wordID, nl, strings.TrimSpace(en), audioURL, rawForms, now.Add(-time.Duration(inserted+1)*time.Hour), strings.TrimSpace(zh))
		if err != nil {
			return err
		}
		seen[nl] = true
		inserted++
		return nil
	}

	for _, w := range words {
		if inserted >= 3 {
			return nil
		}
		var examples []demoExample
		if err := json.Unmarshal(w.examplesRaw, &examples); err != nil {
			continue
		}
		for _, ex := range examples {
			forms := ex.TargetForms
			if len(forms) == 0 {
				forms = []string{w.lemma}
			}
			if err := insert(w.id, ex.NL, ex.EN, ex.ZH, forms, ex.AudioURL); err != nil {
				return err
			}
			if inserted >= 3 {
				return nil
			}
		}
	}

	// Fallback to corpus sentences when seeded words lack inline examples.
	for _, w := range words {
		if inserted >= 3 {
			return nil
		}
		var nl, en string
		err := tx.QueryRow(ctx, `SELECT nl, en FROM corpus_sentences
			WHERE nl_tsv @@ plainto_tsquery('dutch', $1)
			ORDER BY quality_score DESC, id LIMIT 1`, w.lemma).Scan(&nl, &en)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if err := insert(w.id, nl, en, "", []string{w.lemma}, nil); err != nil {
			return err
		}
	}
	return nil
}

func (s *DemoStore) seedNotes(ctx context.Context, tx pgx.Tx, userID int64, words []demoWord, now time.Time) error {
	notes := 0
	for _, w := range words {
		if notes >= 2 {
			return nil
		}
		var text string
		switch {
		case w.isSeparable && notes < 2:
			text = "Separable verb: particle moves to the end in main clauses."
		case (w.article == "de" || w.article == "het") && notes == 0:
			text = fmt.Sprintf("%s-word; keep the article attached when recalling.", strings.ToUpper(w.article[:1])+w.article[1:])
		case w.hasConj && notes == 1:
			text = "Review past tense and participle together."
		default:
			continue
		}
		if _, err := tx.Exec(ctx, `INSERT INTO user_word_notes (user_id, word_id, note, updated_at)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (user_id, word_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`,
			userID, w.id, text, now.Add(-time.Duration(notes+1)*time.Hour)); err != nil {
			return err
		}
		notes++
	}
	return nil
}
