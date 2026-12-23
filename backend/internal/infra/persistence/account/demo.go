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
	"thoth/backend/internal/domain/study"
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
	if err := s.queries.EnsureDemoUser(ctx, sqlcdb.EnsureDemoUserParams{
		Email: email, PasswordHash: passwordHash, DisplayName: displayName,
	}); err != nil {
		return domainaccount.User{}, err
	}
	row, err := s.queries.FindUserByEmail(ctx, email)
	if err != nil {
		return domainaccount.User{}, accountError(err)
	}
	return domainaccount.User{
		ID: row.ID, Email: row.Email, DisplayName: row.DisplayName,
		Role: row.Role, CreatedAt: row.CreatedAt, IsDemo: true,
	}, nil
}

func (s *DemoStore) DemoState(ctx context.Context, userID int64) (time.Time, bool, error) {
	var last time.Time
	var hasProgress bool
	err := s.pool.QueryRow(ctx, `SELECT
		COALESCE(GREATEST(
			(SELECT max(updated_at) FROM user_progress WHERE user_id = $1),
			(SELECT max(reviewed_at) FROM review_logs WHERE user_id = $1),
			(SELECT max(occurred_at) FROM practice_attempts WHERE user_id = $1),
			(SELECT max(updated_at) FROM user_mistakes WHERE user_id = $1),
			(SELECT max(updated_at) FROM user_deck_settings WHERE user_id = $1),
			(SELECT max(updated_at) FROM user_word_notes WHERE user_id = $1),
			(SELECT max(created_at) FROM user_favorite_examples WHERE user_id = $1),
			(SELECT max(created_at) FROM sprint_sessions WHERE user_id = $1),
			(SELECT max(updated_at) FROM user_preferences WHERE user_id = $1)
		), '1970-01-01T00:00:00Z'::timestamptz),
		EXISTS(SELECT 1 FROM user_progress WHERE user_id = $1)`, userID).Scan(&last, &hasProgress)
	return last.UTC(), hasProgress, err
}

type demoWord struct {
	id          int64
	lemma       string
	pos         string
	article     string
	en          string
	hasConj     bool
	isSeparable bool
	examplesRaw json.RawMessage
	audioURL    *string
}

type demoExample struct {
	NL          string   `json:"nl"`
	EN          string   `json:"en"`
	TargetForms []string `json:"target_forms"`
	AudioURL    *string  `json:"audio_url"`
}

func (s *DemoStore) ResetDemo(ctx context.Context, userID int64, now time.Time) error {
	now = now.UTC()
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := sqlcdb.New(tx)
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('thoth.demo.reset'), hashtext($1::bigint::text))`, userID); err != nil {
			return err
		}
		if err := q.LockUserDeckSettings(ctx, userID); err != nil {
			return err
		}
		// Remove only the demo user's records across user-owned tables.
		for _, stmt := range []string{
			`DELETE FROM practice_attempts WHERE user_id = $1`,
			`DELETE FROM user_mistakes WHERE user_id = $1`,
			`DELETE FROM review_logs WHERE user_id = $1`,
			`DELETE FROM study_operations WHERE user_id = $1`,
			`DELETE FROM sprint_sessions WHERE user_id = $1`,
			`DELETE FROM daily_checkins WHERE user_id = $1`,
			`DELETE FROM user_word_notes WHERE user_id = $1`,
			`DELETE FROM user_favorite_examples WHERE user_id = $1`,
			`DELETE FROM user_captures WHERE user_id = $1`,
			`DELETE FROM capture_daily_usage WHERE user_id = $1`,
			`DELETE FROM user_progress WHERE user_id = $1`,
			`DELETE FROM user_deck_settings WHERE user_id = $1`,
			`DELETE FROM user_preferences WHERE user_id = $1`,
			`DELETE FROM decks WHERE owner_user_id = $1 AND is_public = FALSE`,
		} {
			if _, err := tx.Exec(ctx, stmt, userID); err != nil {
				return err
			}
		}

		if _, err := tx.Exec(ctx, `INSERT INTO user_preferences (user_id, auto_play, article_colors, syllable_breaks, review_batch_size, updated_at)
			VALUES ($1, 'all', TRUE, TRUE, 0, $2)`, userID, now); err != nil {
			return err
		}

		var deckID int64
		var deckWordsCount int
		err := tx.QueryRow(ctx, `SELECT d.id, count(dw.word_id)::int AS word_cnt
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
		if _, err := tx.Exec(ctx, `INSERT INTO user_deck_settings (user_id, deck_id, daily_new_limit, daily_review_limit, is_active, hide_article_before_answer, updated_at)
			VALUES ($1, $2, 20, 100, TRUE, FALSE, $3)`, userID, deckID, now); err != nil {
			return err
		}

		reserve := max(1, min(10, deckWordsCount/2))
		rows, err := tx.Query(ctx, `WITH reserved AS (
				SELECT word_id FROM deck_words WHERE deck_id = $1 ORDER BY sort_order, word_id LIMIT $2
			)
			SELECT w.id, w.lemma, COALESCE(w.pos, ''), COALESCE(w.article, ''), COALESCE(w.senses->0->>'en', ''),
			       (w.conjugations IS NOT NULL), COALESCE((w.conjugations->>'is_separable') = 'true', FALSE),
			       COALESCE(w.examples, '[]'::jsonb), w.audio_word_url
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
			if err := rows.Scan(&w.id, &w.lemma, &w.pos, &w.article, &w.en, &w.hasConj, &w.isSeparable, &w.examplesRaw, &w.audioURL); err != nil {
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
		if err := s.seedMistakes(ctx, q, userID, words, now); err != nil {
			return err
		}
		if err := s.seedSentences(ctx, tx, userID, words, now); err != nil {
			return err
		}
		return s.seedNotes(ctx, tx, userID, words, now)
	})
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
		isWeak := i < 2
		fav := i < 3
		gradTime := now.Add(-30 * time.Hour)
		if isWeak {
			gradTime = now.Add(-48 * time.Hour)
		}
		card, err := s.engine.Graduate(gradTime, false)
		if err != nil {
			return err
		}
		logTimes := []struct {
			mode   string
			rating string
			at     time.Time
		}{{"learn", string(card.Rating), gradTime}}
		consecLapses := 0
		if isWeak {
			r1Time := now.Add(-36 * time.Hour)
			r1, err := s.engine.Review(card.CardJSON, r1Time, domainsrs.RatingAgain)
			if err != nil {
				return err
			}
			r2Time := now.Add(-35 * time.Hour)
			r2, err := s.engine.Review(r1.CardJSON, r2Time, domainsrs.RatingAgain)
			if err != nil {
				return err
			}
			card = r2
			consecLapses = 2
			logTimes = append(logTimes,
				struct {
					mode   string
					rating string
					at     time.Time
				}{"review", string(r1.Rating), r1Time},
				struct {
					mode   string
					rating string
					at     time.Time
				}{"review", string(r2.Rating), r2Time},
			)
		}
		lastReview := logTimes[len(logTimes)-1].at
		if _, err := tx.Exec(ctx, `INSERT INTO user_progress
			(user_id, word_id, status, is_favorite, fsrs_card, due_at, reps, lapses, consecutive_lapses, last_review_at, sync_seq, updated_at)
			VALUES ($1, $2, 'learned', $3, $4, $5, $6, $7, $8, $9, nextval('user_progress_sync_seq'), $10)`,
			userID, w.id, fav, card.CardJSON, card.DueAt, card.Reps, card.Lapses, consecLapses, lastReview, now); err != nil {
			return err
		}
		for _, entry := range logTimes {
			if _, err := tx.Exec(ctx, `INSERT INTO review_logs (user_id, word_id, mode, rating, reviewed_at, duration_ms)
				VALUES ($1, $2, $3, $4, $5, 2400)`, userID, w.id, entry.mode, entry.rating, entry.at); err != nil {
				return err
			}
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
			(user_id, word_id, status, is_favorite, fsrs_card, due_at, reps, lapses, consecutive_lapses, last_review_at, sync_seq, updated_at)
			VALUES ($1, $2, 'mastered', FALSE, $3, $4, $5, $6, 0, $7, nextval('user_progress_sync_seq'), $8)`,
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

type mistakeSeed struct {
	word      demoWord
	skill     string
	exercise  string
	state     string
	errorCode string
	lapses    int32
	offset    time.Duration
}

func (s *DemoStore) seedMistakes(ctx context.Context, q *sqlcdb.Queries, userID int64, words []demoWord, now time.Time) error {
	if len(words) == 0 {
		return nil
	}
	var seeds []mistakeSeed
	used := map[string]bool{}
	pick := func(match func(demoWord) bool) (demoWord, bool) {
		for _, w := range words {
			if match(w) {
				return w, true
			}
		}
		return demoWord{}, false
	}

	if w, ok := pick(func(w demoWord) bool { return w.article == "de" || w.article == "het" }); ok {
		seeds = append(seeds, mistakeSeed{
			word: w, skill: domainstudy.SkillArticle, exercise: domainstudy.ExerciseChoice,
			state: domainstudy.MistakeOpen, errorCode: "wrong_article", lapses: 2, offset: -2 * time.Hour,
		})
		used[fmt.Sprintf("%d:%s", w.id, domainstudy.SkillArticle)] = true
	}
	if w, ok := pick(func(w demoWord) bool { return w.isSeparable }); ok {
		seeds = append(seeds, mistakeSeed{
			word: w, skill: domainstudy.SkillConjugation, exercise: domainstudy.ExerciseTyping,
			state: domainstudy.MistakeOpen, errorCode: "missing_separable_particle", lapses: 1, offset: -3 * time.Hour,
		})
		used[fmt.Sprintf("%d:%s", w.id, domainstudy.SkillConjugation)] = true
	} else if w, ok := pick(func(w demoWord) bool { return w.hasConj }); ok {
		seeds = append(seeds, mistakeSeed{
			word: w, skill: domainstudy.SkillConjugation, exercise: domainstudy.ExerciseTyping,
			state: domainstudy.MistakeOpen, errorCode: "wrong_past_participle", lapses: 1, offset: -3 * time.Hour,
		})
		used[fmt.Sprintf("%d:%s", w.id, domainstudy.SkillConjugation)] = true
	}
	if w, ok := pick(func(w demoWord) bool { return !used[fmt.Sprintf("%d:%s", w.id, domainstudy.SkillSpelling)] }); ok {
		seeds = append(seeds, mistakeSeed{
			word: w, skill: domainstudy.SkillSpelling, exercise: domainstudy.ExerciseTyping,
			state: domainstudy.MistakeClearing, errorCode: "vowel_length", lapses: 1, offset: -4 * time.Hour,
		})
	}

	for i, m := range seeds {
		targetKey := "word:" + m.word.lemma
		wid := m.word.id
		target, err := q.UpsertLearningTarget(ctx, sqlcdb.UpsertLearningTargetParams{
			Kind: domainstudy.TargetWord, WordID: &wid, TargetKey: targetKey,
		})
		if err != nil {
			return err
		}
		promptHash := fmt.Sprintf("demo-%s-%d", m.skill, m.word.id)
		sample, err := json.Marshal(map[string]any{"lemma": m.word.lemma, "en": m.word.en})
		if err != nil {
			return err
		}
		at := now.Add(m.offset)
		if err := q.UpsertUserMistake(ctx, sqlcdb.UpsertUserMistakeParams{
			UserID: userID, TargetID: target.ID, Skill: m.skill, State: m.state,
			LastErrorCode: m.errorCode, LastPromptHash: promptHash, SamplePrompt: sample,
			LapseCount: m.lapses, UpdatedAt: at,
		}); err != nil {
			return err
		}
		opKey := fmt.Sprintf("demo-mistake-%d-%s", i, m.skill)
		resp, err := json.Marshal(map[string]any{
			"recorded": true, "already_recorded": false, "target_id": target.ID,
			"skill": m.skill, "mistake_state": m.state,
		})
		if err != nil {
			return err
		}
		duration := int32(2100)
		if err := q.InsertPracticeAttempt(ctx, sqlcdb.InsertPracticeAttemptParams{
			UserID: userID, OperationKey: opKey, RequestHash: "", TargetID: target.ID,
			Skill: m.skill, ExerciseType: m.exercise, PromptHash: promptHash,
			Correct: m.state == domainstudy.MistakeClearing, HintUsed: false,
			ErrorCode: m.errorCode, DurationMs: &duration, OccurredAt: at, Response: resp,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *DemoStore) seedSentences(ctx context.Context, tx pgx.Tx, userID int64, words []demoWord, now time.Time) error {
	seen := map[string]bool{}
	inserted := 0
	insert := func(wordID int64, nl, en string, forms []string, audioURL *string) error {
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
			(user_id, word_id, nl, en, audio_url, source_type, target_forms, created_at)
			VALUES ($1, $2, $3, $4, $5, 'word_example', $6, $7)
			ON CONFLICT (user_id, nl) DO NOTHING`,
			userID, wordID, nl, strings.TrimSpace(en), audioURL, rawForms, now.Add(-time.Duration(inserted+1)*time.Hour))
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
			if err := insert(w.id, ex.NL, ex.EN, forms, ex.AudioURL); err != nil {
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
		if err := insert(w.id, nl, en, []string{w.lemma}, nil); err != nil {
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
