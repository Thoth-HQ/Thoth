package interfaceshttpstudy

import (
	"encoding/json"
	"time"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

type graduateRequest struct {
	WordID    int64 `json:"word_id"`
	HadErrors bool  `json:"had_errors"`
}

type reviewRequest struct {
	WordID int64            `json:"word_id"`
	Rating domainsrs.Rating `json:"rating"`
}

type DeckList struct {
	Decks []DeckSummary `json:"decks"`
}

type ActiveDeck struct {
	ID                      int64  `json:"id"`
	Slug                    string `json:"slug"`
	Name                    string `json:"name"`
	DailyNewLimit           int    `json:"daily_new_limit"`
	DailyReviewLimit        int    `json:"daily_review_limit"`
	HideArticleBeforeAnswer bool   `json:"hide_article_before_answer"`
}

type DeckSummary struct {
	ActiveDeck
	Description   string `json:"description"`
	TotalWords    int    `json:"total_words"`
	LearnedWords  int    `json:"learned_words"`
	MasteredWords int    `json:"mastered_words"`
	IsActive      bool   `json:"is_active"`
}

type DeckSettingsPatch struct {
	DailyNewLimit           *int  `json:"daily_new_limit"`
	DailyReviewLimit        *int  `json:"daily_review_limit"`
	HideArticleBeforeAnswer *bool `json:"hide_article_before_answer"`
	IsActive                *bool `json:"is_active"`
}

type HomeSummary struct {
	ActiveDeck     ActiveDeck `json:"active_deck"`
	LearnRemaining int        `json:"learn_remaining"`
	ReviewDue      int        `json:"review_due"`
	TodayLearned   int        `json:"today_learned"`
	TodayReviewed  int        `json:"today_reviewed"`
	CheckedInToday bool       `json:"checked_in_today"`
	StreakDays     int        `json:"streak_days"`
}

type Checkin struct {
	Date          string `json:"date"`
	LearnedCount  int    `json:"learned_count"`
	ReviewedCount int    `json:"reviewed_count"`
}

type Totals struct {
	Learned   int `json:"learned"`
	Mastered  int `json:"mastered"`
	Favorites int `json:"favorites"`
}

type StatsResult struct {
	Checkins   []Checkin     `json:"checkins"`
	StreakDays int           `json:"streak_days"`
	Totals     Totals        `json:"totals"`
	Decks      []DeckSummary `json:"decks"`
}

type IntervalPreview struct {
	DueAt           time.Time `json:"due_at"`
	IntervalSeconds int64     `json:"interval_seconds"`
	Label           string    `json:"label"`
}

type Preview struct {
	Good  IntervalPreview `json:"good"`
	Hard  IntervalPreview `json:"hard"`
	Again IntervalPreview `json:"again"`
}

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

type Choice struct {
	WordID int64  `json:"word_id"`
	POS    string `json:"pos"`
	EN     string `json:"en"`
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

type ReviewItem struct {
	Word      Word    `json:"word"`
	Intervals Preview `json:"intervals"`
}

type ReviewSessionResult struct {
	DailyReviewLimit int          `json:"daily_review_limit"`
	TodayReviewed    int          `json:"today_reviewed"`
	Items            []ReviewItem `json:"items"`
}

type WordListResult struct {
	Items []Word `json:"items"`
	Total int    `json:"total"`
	Page  int    `json:"page"`
	Limit int    `json:"limit"`
}

type GraduateResult struct {
	WordID           int64     `json:"word_id"`
	Status           string    `json:"status"`
	DueAt            time.Time `json:"due_at"`
	Reps             int       `json:"reps"`
	Lapses           int       `json:"lapses"`
	AlreadyGraduated bool      `json:"already_graduated"`
}

type ReviewResult struct {
	Intervals       *Preview  `json:"intervals,omitempty"`
	AlreadyReviewed bool      `json:"already_reviewed"`
	WordID          int64     `json:"word_id"`
	Status          string    `json:"status"`
	DueAt           time.Time `json:"due_at"`
	Reps            int       `json:"reps"`
	Lapses          int       `json:"lapses"`
}

type WordFlagsPatch struct {
	IsFavorite *bool `json:"is_favorite"`
	Mastered   *bool `json:"mastered"`
}

type WordFlagsResult struct {
	WordID     int64  `json:"word_id"`
	Status     string `json:"status"`
	IsFavorite bool   `json:"is_favorite"`
}

// Empty collections are JSON arrays even when the source slice is nil.
func mapSlice[T, U any](src []T, convert func(T) U) []U {
	out := make([]U, len(src))
	for i, item := range src {
		out[i] = convert(item)
	}
	return out
}

func deckSummary(d domainstudy.DeckSummary) DeckSummary {
	return DeckSummary{
		ActiveDeck: ActiveDeck(d.ActiveDeck), Description: d.Description, TotalWords: d.TotalWords,
		LearnedWords: d.LearnedWords, MasteredWords: d.MasteredWords, IsActive: d.IsActive,
	}
}

func homeSummary(h domainstudy.HomeSummary) HomeSummary {
	return HomeSummary{
		ActiveDeck: ActiveDeck(h.ActiveDeck), LearnRemaining: h.LearnRemaining, ReviewDue: h.ReviewDue,
		TodayLearned: h.TodayLearned, TodayReviewed: h.TodayReviewed, CheckedInToday: h.CheckedInToday,
		StreakDays: h.StreakDays,
	}
}

func word(w domainstudy.Word) Word {
	return Word{
		ID: w.ID, Lemma: w.Lemma, Syllables: w.Syllables, Variants: w.Variants, IsReflexive: w.IsReflexive,
		IPA: w.IPA, POS: w.POS, Poses: w.Poses, Article: w.Article, Plural: w.Plural,
		Conjugations: w.Conjugations, Senses: w.Senses, Examples: w.Examples, Collocations: w.Collocations,
		Derivatives: w.Derivatives, Morphology: w.Morphology, Synonyms: w.Synonyms, AudioWordURL: w.AudioWordURL,
		Status: w.Status, IsFavorite: w.IsFavorite, DueAt: w.DueAt, Reps: w.Reps, Lapses: w.Lapses,
	}
}

func learnSession(s applicationstudy.LearnSessionResult) LearnSessionResult {
	return LearnSessionResult{
		Deck: ActiveDeck(s.Deck), HideArticleBeforeAnswer: s.HideArticleBeforeAnswer,
		DailyNewLimit: s.DailyNewLimit, TodayLearned: s.TodayLearned,
		Items: mapSlice(s.Items, func(item applicationstudy.LearnItem) LearnItem {
			return LearnItem{
				Word:    word(item.Word),
				Choices: mapSlice(item.Choices, func(c domainstudy.Choice) Choice { return Choice(c) }),
			}
		}),
	}
}

func preview(p domainsrs.Preview) Preview {
	return Preview{Good: IntervalPreview(p.Good), Hard: IntervalPreview(p.Hard), Again: IntervalPreview(p.Again)}
}

func reviewSession(s applicationstudy.ReviewSessionResult) ReviewSessionResult {
	return ReviewSessionResult{
		DailyReviewLimit: s.DailyReviewLimit, TodayReviewed: s.TodayReviewed,
		Items: mapSlice(s.Items, func(item applicationstudy.ReviewItem) ReviewItem {
			return ReviewItem{Word: word(item.Word), Intervals: preview(item.Intervals)}
		}),
	}
}

func reviewResult(r domainstudy.ReviewResult) ReviewResult {
	result := ReviewResult{
		AlreadyReviewed: r.AlreadyReviewed, WordID: r.WordID, Status: r.Status,
		DueAt: r.DueAt, Reps: r.Reps, Lapses: r.Lapses,
	}
	if r.Intervals != nil {
		result.Intervals = new(preview(*r.Intervals))
	}
	return result
}

func statsResult(s domainstudy.StatsSummary) StatsResult {
	return StatsResult{
		Checkins:   mapSlice(s.Checkins, func(c domainstudy.Checkin) Checkin { return Checkin(c) }),
		StreakDays: s.StreakDays, Totals: Totals(s.Totals), Decks: mapSlice(s.Decks, deckSummary),
	}
}
