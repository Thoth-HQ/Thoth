package study

import (
	"context"
	"encoding/json"
	"math"
	"math/rand/v2"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"thoth/backend/internal/srs"
)

type Word struct {
	ID           int64           `json:"id"`
	Lemma        string          `json:"lemma"`
	Syllables    *string         `json:"syllables"`
	Variants     []string        `json:"variants"`
	IsReflexive  bool            `json:"is_reflexive"`
	IPA          *string         `json:"ipa"`
	POS          string          `json:"pos"`
	Poses        []string        `json:"poses"`
	Article      *string         `json:"article"`
	Plural       *string         `json:"plural"`
	Conjugations json.RawMessage `json:"conjugations"`
	Senses       json.RawMessage `json:"senses"`
	Examples     json.RawMessage `json:"examples"`
	Collocations json.RawMessage `json:"collocations"`
	Derivatives  json.RawMessage `json:"derivatives"`
	Morphology   json.RawMessage `json:"morphology"`
	Synonyms     json.RawMessage `json:"synonyms"`
	AudioWordURL *string         `json:"audio_word_url"`
	Status       string          `json:"status"`
	IsFavorite   bool            `json:"is_favorite"`
	DueAt        *time.Time      `json:"due_at"`
	Reps         int             `json:"reps"`
	Lapses       int             `json:"lapses"`
}

const wordColumns = `w.id,w.lemma,w.syllables,coalesce(nullif(w.variants,'null'::jsonb),'[]'::jsonb),
 w.is_reflexive,w.ipa,coalesce(w.pos,''),coalesce(nullif(w.poses,'null'::jsonb),'[]'::jsonb),
 w.article,w.plural,w.conjugations,w.senses,w.examples,w.collocations,w.derivatives,w.morphology,w.synonyms,w.audio_word_url,
 coalesce(p.status,'new'),coalesce(p.is_favorite,false),p.due_at,coalesce(p.reps,0),coalesce(p.lapses,0)`

type Choice struct {
	WordID int64  `json:"word_id"`
	POS    string `json:"pos"`
	EN     string `json:"en"`
}

type candidate struct {
	Choice
	Lemma    string
	SameDeck bool
}

func choices(target Choice, synonyms []string, pool []candidate) []Choice {
	excluded := make(map[string]bool, len(synonyms))
	for _, word := range synonyms {
		lemma := strings.ToLower(strings.TrimSpace(word))
		excluded[lemma] = true
		excluded[strings.TrimSuffix(strings.TrimPrefix(lemma, "zich "), " (zich)")] = true
	}
	var tiers [4][]Choice
	for i := range pool {
		j := i + rand.IntN(len(pool)-i)
		pool[i], pool[j] = pool[j], pool[i]
		c := pool[i]
		if c.EN == "" || c.WordID == target.WordID || excluded[strings.ToLower(c.Lemma)] {
			continue
		}
		tier := 0
		if !c.SameDeck {
			tier += 2
		}
		if target.POS != c.POS {
			tier++
		}
		if len(tiers[tier]) < 3 {
			tiers[tier] = append(tiers[tier], c.Choice)
		}
		if len(tiers[0]) == 3 {
			break
		}
	}
	out := []Choice{target}
	for _, tier := range tiers {
		out = append(out, tier[:min(4-len(out), len(tier))]...)
	}
	rand.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}

type LearnItem struct {
	Word    Word     `json:"word"`
	Choices []Choice `json:"choices"`
}

type LearnSessionResult struct {
	Deck                    ActiveDeck  `json:"deck"`
	HideArticleBeforeAnswer bool        `json:"hide_article_before_answer"`
	DailyNewLimit           int         `json:"daily_new_limit"`
	TodayLearned            int         `json:"today_learned"`
	Items                   []LearnItem `json:"items"`
}

const newWords = ` FROM words w JOIN deck_words dw ON dw.word_id=w.id
 LEFT JOIN user_progress p ON p.word_id=w.id AND p.user_id=$1
 WHERE dw.deck_id=$2 AND (p.word_id IS NULL OR p.status='new')`

func (s *Service) LearnSession(ctx context.Context, userID int64) (LearnSessionResult, error) {
	result := LearnSessionResult{Items: []LearnItem{}}
	deck, err := s.ensureActiveDeck(ctx, userID)
	if err != nil {
		return result, err
	}
	result.Deck = deck
	result.HideArticleBeforeAnswer = deck.HideArticleBeforeAnswer
	result.DailyNewLimit = deck.DailyNewLimit
	date, _, _ := s.day(s.now())
	result.TodayLearned, _, err = s.today(ctx, userID, date)
	remaining := deck.DailyNewLimit - result.TodayLearned
	if err != nil || remaining <= 0 {
		return result, err
	}
	rows, err := s.pool.Query(ctx, `SELECT `+wordColumns+`,w.senses->0->>'en',
 ARRAY(SELECT elem->>'word' FROM jsonb_array_elements(coalesce(w.synonyms, '[]'::jsonb)) elem)`+newWords+` ORDER BY dw.sort_order,w.id LIMIT $3`, userID, deck.ID, remaining)
	if err != nil {
		return result, err
	}
	type question struct {
		Word
		EN       string
		Excluded []string
	}
	questions, err := pgx.CollectRows(rows, pgx.RowToStructByPos[question])
	if err != nil || len(questions) == 0 {
		return result, err
	}
	const candidateColumns = `SELECT w.id,coalesce(w.pos,''),coalesce(w.senses->0->>'en',''),w.lemma,`
	rows, err = s.pool.Query(ctx, candidateColumns+`true
 FROM deck_words dw JOIN words w ON w.id=dw.word_id
 WHERE dw.deck_id=$1 ORDER BY dw.sort_order,w.id LIMIT 250`, deck.ID)
	if err != nil {
		return result, err
	}
	pool, err := pgx.CollectRows(rows, pgx.RowToStructByPos[candidate])
	if err != nil {
		return result, err
	}
	rows, err = s.pool.Query(ctx, candidateColumns+`false FROM words w ORDER BY w.id LIMIT 150`)
	if err != nil {
		return result, err
	}
	global, err := pgx.CollectRows(rows, pgx.RowToStructByPos[candidate])
	if err != nil {
		return result, err
	}
	inDeck := make(map[int64]bool, len(pool))
	for _, c := range pool {
		inDeck[c.WordID] = true
	}
	for _, c := range global {
		if !inDeck[c.WordID] {
			pool = append(pool, c)
		}
	}
	for _, q := range questions {
		answer := Choice{q.ID, q.POS, q.EN}
		result.Items = append(result.Items, LearnItem{q.Word, choices(answer, q.Excluded, pool)})
	}
	return result, nil
}

type ReviewItem struct {
	Word      Word        `json:"word"`
	Intervals srs.Preview `json:"intervals"`
}

type ReviewSessionResult struct {
	DailyReviewLimit int          `json:"daily_review_limit"`
	TodayReviewed    int          `json:"today_reviewed"`
	Items            []ReviewItem `json:"items"`
}

func (s *Service) ReviewSession(ctx context.Context, userID int64, deckID *int64) (ReviewSessionResult, error) {
	result := ReviewSessionResult{Items: []ReviewItem{}}
	if err := s.validateDeck(ctx, deckID); err != nil {
		return result, err
	}
	deck, err := s.ensureActiveDeck(ctx, userID)
	if err != nil {
		return result, err
	}
	result.DailyReviewLimit = deck.DailyReviewLimit
	now := s.now()
	date, start, end := s.day(now)
	_, result.TodayReviewed, err = s.today(ctx, userID, date)
	if err != nil {
		return result, err
	}
	// Retests already count toward today's unique reviews, even at the daily limit.
	remaining := max(0, deck.DailyReviewLimit-result.TodayReviewed)
	rows, err := s.pool.Query(ctx, `WITH latest AS (
 SELECT DISTINCT ON (word_id) word_id,rating FROM review_logs
 WHERE user_id=$1 AND mode='review' AND reviewed_at>=$5 AND reviewed_at<$6
 ORDER BY word_id,reviewed_at DESC,id DESC
), eligible AS (
 SELECT p.word_id,p.due_at,coalesce(l.rating='again',false) AS retest
 FROM user_progress p LEFT JOIN latest l ON l.word_id=p.word_id
 WHERE p.user_id=$1 AND p.status='learned' AND (p.due_at<=$2 OR l.rating='again')
 AND ($3::bigint IS NULL OR EXISTS(SELECT 1 FROM deck_words dw WHERE dw.word_id=p.word_id AND dw.deck_id=$3))
), queue AS (
 (SELECT word_id FROM eligible WHERE NOT retest ORDER BY due_at,word_id LIMIT $4)
 UNION ALL SELECT word_id FROM eligible WHERE retest
)
 SELECT `+wordColumns+`,p.fsrs_card FROM queue q JOIN words w ON w.id=q.word_id
 JOIN user_progress p ON p.user_id=$1 AND p.word_id=q.word_id
 ORDER BY p.due_at,w.id LIMIT $7`, userID, now, deckID, remaining, start, end, deck.DailyReviewLimit)
	if err != nil {
		return result, err
	}
	type due struct {
		Word
		Card json.RawMessage
	}
	result.Items, err = pgx.AppendRows(result.Items, rows, func(row pgx.CollectableRow) (ReviewItem, error) {
		d, err := pgx.RowToStructByPos[due](row)
		if err != nil {
			return ReviewItem{}, err
		}
		preview, err := s.srs.PreviewIntervals(d.Card, now)
		return ReviewItem{d.Word, preview}, err
	})
	return result, err
}

type WordListResult struct {
	Items []Word `json:"items"`
	Total int    `json:"total"`
	Page  int    `json:"page"`
	Limit int    `json:"limit"`
}

func (s *Service) ListWords(ctx context.Context, userID int64, filter string, deckID *int64, page, limit int) (WordListResult, error) {
	if page == 0 {
		page = 1
	}
	if limit == 0 {
		limit = 20
	}
	result := WordListResult{Items: []Word{}, Page: page, Limit: limit}
	predicate := map[string]string{"favorites": "p.is_favorite = TRUE", "mastered": "p.status = 'mastered'", "learned": "p.status = 'learned'"}[filter]
	if predicate == "" || limit < 1 || limit > 100 || page < 1 || page-1 > math.MaxInt/limit {
		return result, ErrInvalidInput
	}
	if err := s.validateDeck(ctx, deckID); err != nil {
		return result, err
	}
	from := ` FROM user_progress p JOIN words w ON w.id=p.word_id WHERE p.user_id=$1 AND ` + predicate + `
 AND ($2::bigint IS NULL OR EXISTS(SELECT 1 FROM deck_words dw WHERE dw.word_id=w.id AND dw.deck_id=$2))`
	if err := s.pool.QueryRow(ctx, `SELECT count(*)`+from, userID, deckID).Scan(&result.Total); err != nil {
		return result, err
	}
	rows, err := s.pool.Query(ctx, `SELECT `+wordColumns+from+` ORDER BY p.updated_at DESC,w.id LIMIT $3 OFFSET $4`, userID, deckID, limit, (page-1)*limit)
	if err != nil {
		return result, err
	}
	result.Items, err = pgx.AppendRows(result.Items, rows, pgx.RowToStructByPos[Word])
	return result, err
}
