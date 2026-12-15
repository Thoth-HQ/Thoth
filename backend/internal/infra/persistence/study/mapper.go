package infrastudy

import (
	"encoding/json"
	"fmt"
	"time"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

func activeDeck(row sqlcdb.FindActiveDeckRow) domainstudy.ActiveDeck {
	return domainstudy.ActiveDeck{ID: row.ID, Slug: row.Slug, Name: row.Name, DailyNewLimit: int(row.DailyNewLimit),
		DailyReviewLimit: int(row.DailyReviewLimit), HideArticleBeforeAnswer: row.HideArticleBeforeAnswer}
}

func deckSummary(row sqlcdb.ListDecksRow) domainstudy.DeckSummary {
	return domainstudy.DeckSummary{
		ActiveDeck: domainstudy.ActiveDeck{ID: row.ID, Slug: row.Slug, Name: row.Name, DailyNewLimit: int(row.DailyNewLimit),
			DailyReviewLimit: int(row.DailyReviewLimit), HideArticleBeforeAnswer: row.HideArticleBeforeAnswer},
		Description: row.Description, TotalWords: int(row.TotalWords), LearnedWords: int(row.LearnedWords),
		MasteredWords: int(row.MasteredWords), IsActive: row.IsActive,
	}
}

func candidate(row sqlcdb.ListDeckDistractorsRow) domainstudy.Candidate {
	return domainstudy.Candidate{
		Choice: domainstudy.Choice{WordID: row.WordID, POS: row.POS, EN: row.EN},
		Lemma:  row.Lemma, SameDeck: row.SameDeck,
	}
}

func optionalLimit(n *int) *int32 {
	if n == nil {
		return nil
	}
	return new(int32(*n))
}

// All three word lists have the same projection. Session rows add question or card data.
type wordRow = sqlcdb.ListFavoriteWordsRow

func learnWordRow(r sqlcdb.ListNewDeckWordsRow) wordRow {
	return wordRow{
		ID: r.ID, Lemma: r.Lemma, Syllables: r.Syllables, Variants: r.Variants,
		IsReflexive: r.IsReflexive, IPA: r.IPA, POS: r.POS, Poses: r.Poses,
		Article: r.Article, Plural: r.Plural, Conjugations: r.Conjugations, Senses: r.Senses,
		Examples: r.Examples, Collocations: r.Collocations, Derivatives: r.Derivatives, Morphology: r.Morphology,
		Synonyms: r.Synonyms, AudioWordURL: r.AudioWordURL, Status: r.Status, IsFavorite: r.IsFavorite,
		DueAt: r.DueAt, Reps: r.Reps, Lapses: r.Lapses,
	}
}

func reviewWordRow(r sqlcdb.ListReviewQueueRow) wordRow {
	return wordRow{
		ID: r.ID, Lemma: r.Lemma, Syllables: r.Syllables, Variants: r.Variants,
		IsReflexive: r.IsReflexive, IPA: r.IPA, POS: r.POS, Poses: r.Poses,
		Article: r.Article, Plural: r.Plural, Conjugations: r.Conjugations, Senses: r.Senses,
		Examples: r.Examples, Collocations: r.Collocations, Derivatives: r.Derivatives, Morphology: r.Morphology,
		Synonyms: r.Synonyms, AudioWordURL: r.AudioWordURL, Status: r.Status, IsFavorite: r.IsFavorite,
		DueAt: r.DueAt, Reps: r.Reps, Lapses: r.Lapses,
	}
}

func mapWord(r wordRow) (domainstudy.Word, error) {
	word := domainstudy.Word{
		ID: r.ID, Lemma: r.Lemma, Syllables: r.Syllables,
		IsReflexive: r.IsReflexive, IPA: r.IPA, POS: r.POS,
		Article: r.Article, Plural: r.Plural, Conjugations: r.Conjugations, Senses: r.Senses,
		Examples: r.Examples, Collocations: r.Collocations, Derivatives: r.Derivatives, Morphology: r.Morphology,
		Synonyms: r.Synonyms, AudioWordURL: r.AudioWordURL, Status: r.Status, IsFavorite: r.IsFavorite,
		DueAt: r.DueAt, Reps: int(r.Reps), Lapses: int(r.Lapses),
	}
	if err := json.Unmarshal(r.Variants, &word.Variants); err != nil {
		return domainstudy.Word{}, fmt.Errorf("decode words.variants: %w", err)
	}
	if err := json.Unmarshal(r.Poses, &word.Poses); err != nil {
		return domainstudy.Word{}, fmt.Errorf("decode words.poses: %w", err)
	}
	return word, nil
}

// study_operations responses must remain readable across deployments.
type graduateResponse struct {
	WordID           int64     `json:"word_id"`
	Status           string    `json:"status"`
	DueAt            time.Time `json:"due_at"`
	Reps             int       `json:"reps"`
	Lapses           int       `json:"lapses"`
	AlreadyGraduated bool      `json:"already_graduated"`
}

type intervalResponse struct {
	DueAt           time.Time `json:"due_at"`
	IntervalSeconds int64     `json:"interval_seconds"`
	Label           string    `json:"label"`
}

type previewResponse struct {
	Good  intervalResponse `json:"good"`
	Hard  intervalResponse `json:"hard"`
	Again intervalResponse `json:"again"`
}

type reviewResponse struct {
	WordID          int64            `json:"word_id"`
	Status          string           `json:"status"`
	DueAt           time.Time        `json:"due_at"`
	Reps            int              `json:"reps"`
	Lapses          int              `json:"lapses"`
	AlreadyReviewed bool             `json:"already_reviewed"`
	Intervals       *previewResponse `json:"intervals,omitempty"`
}

func storedReview(r domainstudy.ReviewResult) reviewResponse {
	saved := reviewResponse{WordID: r.WordID, Status: r.Status, DueAt: r.DueAt, Reps: r.Reps, Lapses: r.Lapses, AlreadyReviewed: r.AlreadyReviewed}
	if p := r.Intervals; p != nil {
		saved.Intervals = &previewResponse{Good: intervalResponse(p.Good), Hard: intervalResponse(p.Hard), Again: intervalResponse(p.Again)}
	}
	return saved
}

func (r reviewResponse) result() domainstudy.ReviewResult {
	result := domainstudy.ReviewResult{WordID: r.WordID, Status: r.Status, DueAt: r.DueAt, Reps: r.Reps, Lapses: r.Lapses, AlreadyReviewed: r.AlreadyReviewed}
	if p := r.Intervals; p != nil {
		result.Intervals = &domainsrs.Preview{Good: domainsrs.IntervalPreview(p.Good), Hard: domainsrs.IntervalPreview(p.Hard), Again: domainsrs.IntervalPreview(p.Again)}
	}
	return result
}

func mapWords[T sqlcdb.ListFavoriteWordsRow | sqlcdb.ListMasteredWordsRow | sqlcdb.ListLearnedWordsRow](rows []T, total int64, err error) ([]domainstudy.Word, int, error) {
	if err != nil {
		return nil, 0, err
	}
	words := make([]domainstudy.Word, len(rows))
	for i, row := range rows {
		word, err := mapWord(wordRow(row))
		if err != nil {
			return nil, 0, err
		}
		words[i] = word
	}
	return words, int(total), nil
}
