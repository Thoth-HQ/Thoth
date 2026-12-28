package interfaceshttpstudy

import (
	"encoding/json"
	"errors"
	"strconv"
	"time"
	"unicode/utf8"

	"thoth/backend/internal/application/study"
	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

type graduateRequest struct {
	DeckID         int64         `json:"deck_id"`
	SessionVersion int64         `json:"session_version"`
	DurationMS     optional[int] `json:"duration_ms"`
	WordID         int64         `json:"word_id"`
	HadErrors      *bool         `json:"had_errors"`
}

type reviewRequest struct {
	ScheduleVersion *int64           `json:"schedule_version"`
	DurationMS      optional[int]    `json:"duration_ms"`
	WordID          int64            `json:"word_id"`
	Rating          domainsrs.Rating `json:"rating"`
}

type DeckList struct {
	Decks []DeckSummary `json:"decks"`
}

type ActiveDeck struct {
	SessionVersion          int64  `json:"-"`
	ID                      int64  `json:"id"`
	Slug                    string `json:"slug"`
	Name                    string `json:"name"`
	Series                  string `json:"series"`
	Level                   string `json:"level"`
	IsPublic                bool   `json:"is_public"`
	ContentVersion          int    `json:"content_version"`
	DailyNewLimit           int    `json:"daily_new_limit"`
	HideArticleBeforeAnswer bool   `json:"hide_article_before_answer"`
}

type DeckSummary struct {
	ActiveDeck
	InShelf       bool   `json:"in_shelf"`
	SourceType    string `json:"source_type"`
	Description   string `json:"description"`
	TotalWords    int    `json:"total_words"`
	LearnedWords  int    `json:"learned_words"`
	MasteredWords int    `json:"mastered_words"`
	IsActive      bool   `json:"is_active"`
}

type DeckSettingsPatch struct {
	DailyNewLimit           *int  `json:"daily_new_limit"`
	HideArticleBeforeAnswer *bool `json:"hide_article_before_answer"`
	IsActive                *bool `json:"is_active"`
}

type HomeSummary struct {
	SessionVersion int64             `json:"session_version"`
	Preferences    PreferencesResult `json:"preferences"`
	ActiveDeck     ActiveDeck        `json:"active_deck"`
	LearnRemaining int               `json:"learn_remaining"`
	ReviewDue      int               `json:"review_due"`
	TodayLearned   int               `json:"today_learned"`
	TodayReviewed  int               `json:"today_reviewed"`
	CheckedInToday bool              `json:"checked_in_today"`
	StreakDays     int               `json:"streak_days"`
}

type Checkin struct {
	Date          string `json:"date"`
	LearnedCount  int    `json:"learned_count"`
	ReviewedCount int    `json:"reviewed_count"`
	StudySeconds  int    `json:"study_seconds"`
}

type Totals struct {
	Learned           int `json:"learned"`
	Mastered          int `json:"mastered"`
	Favorites         int `json:"favorites"`
	Notes             int `json:"notes"`
	Sentences         int `json:"sentences"`
	TodayStudySeconds int `json:"today_study_seconds"`
}

type StatsResult struct {
	Preferences PreferencesResult `json:"preferences"`
	Checkins    []Checkin         `json:"checkins"`
	StreakDays  int               `json:"streak_days"`
	Totals      Totals            `json:"totals"`
	Decks       []DeckSummary     `json:"decks"`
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

type LexicalWord struct {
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
}

type Word struct {
	LexicalWord
	Status     string     `json:"status"`
	IsFavorite bool       `json:"is_favorite"`
	DueAt      *time.Time `json:"due_at"`
	Reps       int        `json:"reps"`
	Lapses     int        `json:"lapses"`
}

type Choice struct {
	WordID int64  `json:"word_id"`
	POS    string `json:"pos"`
	EN     string `json:"en"`
	ZH     string `json:"zh,omitempty"`
}

type LearnItem struct {
	Word    Word     `json:"word"`
	Choices []Choice `json:"choices"`
}

type LearnSessionResult struct {
	SessionVersion          int64       `json:"session_version"`
	DeckID                  int64       `json:"deck_id"`
	Deck                    ActiveDeck  `json:"deck"`
	HideArticleBeforeAnswer bool        `json:"hide_article_before_answer"`
	DailyNewLimit           int         `json:"daily_new_limit"`
	TodayLearned            int         `json:"today_learned"`
	Items                   []LearnItem `json:"items"`
}

type ReviewItem struct {
	ScheduleVersion int64   `json:"schedule_version"`
	Word            Word    `json:"word"`
	Intervals       Preview `json:"intervals"`
}

type ReviewSessionResult struct {
	TodayReviewed int          `json:"today_reviewed"`
	Items         []ReviewItem `json:"items"`
}

type WordListResult struct {
	Items []Word `json:"items"`
	Total int    `json:"total"`
	Page  int    `json:"page"`
	Limit int    `json:"limit"`
}

type GraduateResult struct {
	SyncSeq          int64     `json:"sync_seq"`
	WordID           int64     `json:"word_id"`
	Status           string    `json:"status"`
	DueAt            time.Time `json:"due_at"`
	Reps             int       `json:"reps"`
	Lapses           int       `json:"lapses"`
	AlreadyGraduated bool      `json:"already_graduated"`
}

type ReviewResult struct {
	ScheduleVersion int64     `json:"schedule_version"`
	SyncSeq         int64     `json:"sync_seq"`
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
	SyncSeq    int64  `json:"sync_seq"`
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
		ActiveDeck: ActiveDeck(d.ActiveDeck), Description: d.Description, InShelf: d.InShelf, SourceType: d.SourceType, TotalWords: d.TotalWords,
		LearnedWords: d.LearnedWords, MasteredWords: d.MasteredWords, IsActive: d.IsActive,
	}
}

func homeSummary(h domainstudy.HomeSummary) HomeSummary {
	return HomeSummary{
		SessionVersion: h.ActiveDeck.SessionVersion, ActiveDeck: ActiveDeck(h.ActiveDeck), LearnRemaining: h.LearnRemaining, ReviewDue: h.ReviewDue,
		TodayLearned: h.TodayLearned, TodayReviewed: h.TodayReviewed, CheckedInToday: h.CheckedInToday,
		StreakDays: h.StreakDays, Preferences: PreferencesResult(h.Preferences),
	}
}

func lexicalWord(w domainstudy.Word) LexicalWord {
	return LexicalWord{
		ID: w.ID, Lemma: w.Lemma, Syllables: w.Syllables, Variants: w.Variants, IsReflexive: w.IsReflexive,
		IPA: w.IPA, POS: w.POS, Poses: w.Poses, Article: w.Article, Plural: w.Plural,
		Conjugations: w.Conjugations, Senses: w.Senses, Examples: w.Examples, Collocations: w.Collocations,
		Derivatives: w.Derivatives, Morphology: w.Morphology, Synonyms: w.Synonyms, AudioWordURL: w.AudioWordURL,
	}
}

func word(w domainstudy.Word) Word {
	return Word{LexicalWord: lexicalWord(w), Status: w.Status, IsFavorite: w.IsFavorite, DueAt: w.DueAt, Reps: w.Reps, Lapses: w.Lapses}
}

func learnSession(s applicationstudy.LearnSessionResult) LearnSessionResult {
	return LearnSessionResult{
		DeckID: s.Deck.ID, SessionVersion: s.Deck.SessionVersion, Deck: ActiveDeck(s.Deck), HideArticleBeforeAnswer: s.HideArticleBeforeAnswer,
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
		TodayReviewed: s.TodayReviewed,
		Items: mapSlice(s.Items, func(item applicationstudy.ReviewItem) ReviewItem {
			return ReviewItem{ScheduleVersion: item.ScheduleVersion, Word: word(item.Word), Intervals: preview(item.Intervals)}
		}),
	}
}

func graduateResult(r domainstudy.GraduateResult) GraduateResult {
	return GraduateResult{
		SyncSeq: r.SyncSeq, WordID: r.WordID, Status: r.Status, DueAt: r.DueAt,
		Reps: r.Reps, Lapses: r.Lapses, AlreadyGraduated: r.AlreadyGraduated,
	}
}

func reviewResult(r domainstudy.ReviewResult) ReviewResult {
	result := ReviewResult{
		ScheduleVersion: r.ScheduleVersion, SyncSeq: r.SyncSeq, AlreadyReviewed: r.AlreadyReviewed, WordID: r.WordID, Status: r.Status,
		DueAt: r.DueAt, Reps: r.Reps, Lapses: r.Lapses,
	}
	if r.Intervals != nil {
		result.Intervals = new(preview(*r.Intervals))
	}
	return result
}

func statsResult(s domainstudy.StatsSummary) StatsResult {
	return StatsResult{
		Checkins:    mapSlice(s.Checkins, func(c domainstudy.Checkin) Checkin { return Checkin(c) }),
		Preferences: PreferencesResult(s.Preferences),
		StreakDays:  s.StreakDays, Totals: Totals(s.Totals), Decks: mapSlice(s.Decks, deckSummary),
	}
}

// Optional strings may be omitted, but explicit JSON null is not a string.
type requestText string

func (v *requestText) UnmarshalJSON(raw []byte) error {
	if string(raw) == "null" || !utf8.Valid(raw) {
		return errors.New("expected string")
	}
	return json.Unmarshal(raw, (*string)(v))
}

type createDeckRequest struct {
	Name        string      `json:"name"`
	Description requestText `json:"description"`
	Level       requestText `json:"level"`
}

type deckWordRequest struct {
	WordID  int64       `json:"word_id"`
	Section requestText `json:"section"`
}

type DeckWordResult struct {
	DeckID         int64 `json:"deck_id"`
	WordID         int64 `json:"word_id"`
	ContentVersion int   `json:"content_version"`
}

type PackInfo struct {
	DeckID         int64  `json:"deck_id"`
	Slug           string `json:"slug"`
	Name           string `json:"name"`
	Series         string `json:"series"`
	Level          string `json:"level"`
	IsPublic       bool   `json:"is_public"`
	ContentVersion int    `json:"content_version"`
	WordCount      int    `json:"word_count"`
	PackURL        string `json:"pack_url"`
	SHA256         string `json:"sha256,omitempty"`
	Bytes          *int64 `json:"bytes,omitempty"`
}

type PacksManifest struct {
	Packs []PackInfo `json:"packs"`
}

type DeckPack struct {
	SchemaVersion  int               `json:"schema_version"`
	DeckID         int64             `json:"deck_id"`
	Slug           string            `json:"slug"`
	ContentVersion int               `json:"content_version"`
	WordIDs        []int64           `json:"word_ids"`
	Sections       map[string]string `json:"sections"`
	Words          []LexicalWord     `json:"words"`
}

func deckPack(p domainstudy.DeckPack) DeckPack {
	result := DeckPack{SchemaVersion: 1, DeckID: p.DeckID, Slug: p.Slug, ContentVersion: p.ContentVersion,
		WordIDs: make([]int64, len(p.Words)), Sections: make(map[string]string), Words: make([]LexicalWord, len(p.Words))}
	for i, item := range p.Words {
		result.WordIDs[i] = item.Word.ID
		result.Words[i] = lexicalWord(item.Word)
		if item.Section != "" {
			result.Sections[strconv.FormatInt(item.Word.ID, 10)] = item.Section
		}
	}
	return result
}

type ProgressItem struct {
	ScheduleVersion int64      `json:"schedule_version"`
	WordID          int64      `json:"word_id"`
	Status          string     `json:"status"`
	IsFavorite      bool       `json:"is_favorite"`
	DueAt           *time.Time `json:"due_at"`
	Reps            int        `json:"reps"`
	Lapses          int        `json:"lapses"`
	SyncSeq         int64      `json:"sync_seq"`
	UpdatedAt       time.Time  `json:"updated_at"`
}

type PullResult struct {
	Items      []ProgressItem `json:"items"`
	NextSeq    int64          `json:"next_seq"`
	HasMore    bool           `json:"has_more"`
	ServerTime time.Time      `json:"server_time"`
}

type QueueItem struct {
	ScheduleVersion int64   `json:"schedule_version"`
	WordID          int64   `json:"word_id"`
	Intervals       Preview `json:"intervals"`
}

type ReviewQueueResult struct {
	TodayReviewed int         `json:"today_reviewed"`
	Items         []QueueItem `json:"items"`
}

// Omitted fields leave value nil. Explicit null is invalid for a partial update.
type optional[T any] struct {
	value *T
}

func (field *optional[T]) UnmarshalJSON(raw []byte) error {
	if string(raw) == "null" {
		return errors.New("null field")
	}
	return json.Unmarshal(raw, &field.value)
}

type preferencesRequest struct {
	AutoPlay        optional[string] `json:"auto_play"`
	ArticleColors   optional[bool]   `json:"article_colors"`
	SyllableBreaks  optional[bool]   `json:"syllable_breaks"`
	ReviewBatchSize optional[int]    `json:"review_batch_size"`
	Language        optional[string] `json:"language"`
}

type PreferencesResult struct {
	AutoPlay        string `json:"auto_play"`
	ArticleColors   bool   `json:"article_colors"`
	SyllableBreaks  bool   `json:"syllable_breaks"`
	ReviewBatchSize int    `json:"review_batch_size"`
	Language        string `json:"language"`
}

type noteRequest struct {
	Note *requestText `json:"note"`
}

type WordNote struct {
	WordID    int64      `json:"word_id"`
	Note      string     `json:"note"`
	UpdatedAt *time.Time `json:"updated_at"`
}

type WordNoteItem struct {
	WordID       int64     `json:"word_id"`
	Lemma        string    `json:"lemma"`
	Article      *string   `json:"article"`
	EN           string    `json:"en"`
	ZH           string    `json:"zh,omitempty"`
	AudioWordURL *string   `json:"audio_word_url"`
	Note         string    `json:"note"`
	UpdatedAt    time.Time `json:"updated_at"`
}

type Page[T any] struct {
	Items []T `json:"items"`
	Total int `json:"total"`
	Page  int `json:"page"`
	Limit int `json:"limit"`
}

type favoriteExampleRequest struct {
	TargetForms optional[[]requestText] `json:"target_forms"`
	WordID      *int64                  `json:"word_id"`
	NL          requestText             `json:"nl"`
	EN          requestText             `json:"en"`
	ZH          requestText             `json:"zh,omitempty"`
	AudioURL    *requestText            `json:"audio_url"`
	SourceType  requestText             `json:"source_type"`
	SourceTitle requestText             `json:"source_title,omitempty"`
	SourceURL   requestText             `json:"source_url,omitempty"`
}

type FavoriteExample struct {
	TargetForms []string  `json:"target_forms"`
	ID          int64     `json:"id"`
	WordID      *int64    `json:"word_id"`
	NL          string    `json:"nl"`
	EN          string    `json:"en"`
	ZH          string    `json:"zh,omitempty"`
	AudioURL    *string   `json:"audio_url"`
	SourceType  string    `json:"source_type"`
	SourceTitle string    `json:"source_title,omitempty"`
	SourceURL   string    `json:"source_url,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
}

func favoriteExample(e domainstudy.FavoriteExample) FavoriteExample {
	if e.TargetForms == nil {
		e.TargetForms = []string{}
	}
	return FavoriteExample{TargetForms: e.TargetForms, ID: e.ID, WordID: e.WordID, NL: e.NL, EN: e.EN, ZH: e.ZH, AudioURL: e.AudioURL, SourceType: e.SourceType, SourceTitle: e.SourceTitle, SourceURL: e.SourceURL, CreatedAt: e.CreatedAt}
}

type SpellingPracticeWord struct {
	WordID       int64    `json:"word_id"`
	Lemma        string   `json:"lemma"`
	Variants     []string `json:"variants"`
	Syllables    *string  `json:"syllables"`
	Article      *string  `json:"article"`
	POS          string   `json:"pos"`
	EN           string   `json:"en"`
	ZH           string   `json:"zh,omitempty"`
	AudioWordURL *string  `json:"audio_word_url"`
}

type SpellingPracticeResult struct {
	Items []SpellingPracticeWord `json:"items"`
}

type ArticlePracticeWord struct {
	WordID       int64   `json:"word_id"`
	Lemma        string  `json:"lemma"`
	Syllables    *string `json:"syllables"`
	Article      *string `json:"article"`
	EN           string  `json:"en"`
	ZH           string  `json:"zh,omitempty"`
	AudioWordURL *string `json:"audio_word_url"`
}

type ArticlePracticeResult struct {
	Items []ArticlePracticeWord `json:"items"`
}

type sprintRequest struct {
	Total      *int `json:"total"`
	Correct    *int `json:"correct"`
	DurationMS *int `json:"duration_ms"`
}

type SprintResult struct {
	Recorded        bool `json:"recorded"`
	StudySeconds    int  `json:"study_seconds"`
	AlreadyRecorded bool `json:"already_recorded"`
}

type VerbConjugation struct {
	IsSeparable    bool   `json:"is_separable"`
	Auxiliary      string `json:"auxiliary"`
	PresentSG      string `json:"present_sg"`
	PastSG         string `json:"past_sg"`
	PastPL         string `json:"past_pl"`
	PastParticiple string `json:"past_participle"`
}

type VerbPracticeWord struct {
	WordID       int64           `json:"word_id"`
	Lemma        string          `json:"lemma"`
	Syllables    *string         `json:"syllables"`
	IsReflexive  bool            `json:"is_reflexive"`
	EN           string          `json:"en"`
	ZH           string          `json:"zh,omitempty"`
	AudioWordURL *string         `json:"audio_word_url"`
	Conjugations VerbConjugation `json:"conjugations"`
}

type VerbPracticeResult struct {
	Items []VerbPracticeWord `json:"items"`
}

type ExportWord struct {
	WordID     int64     `json:"word_id"`
	Lemma      string    `json:"lemma"`
	Article    *string   `json:"article"`
	Pos        *string   `json:"pos"`
	Plural     *string   `json:"plural"`
	EN         string    `json:"en"`
	ZH         string    `json:"zh,omitempty"`
	NL         string    `json:"nl"`
	ExampleNL  string    `json:"example_nl"`
	ExampleEN  string    `json:"example_en"`
	ExampleZH  string    `json:"example_zh,omitempty"`
	Status     string    `json:"status"`
	IsFavorite bool      `json:"is_favorite"`
	Reps       int32     `json:"reps"`
	Lapses     int32     `json:"lapses"`
	Note       string    `json:"note"`
	UpdatedAt  time.Time `json:"updated_at"`
}

type ExportNote struct {
	WordID    int64     `json:"word_id"`
	Lemma     string    `json:"lemma"`
	Article   *string   `json:"article"`
	EN        string    `json:"en"`
	ZH        string    `json:"zh,omitempty"`
	Note      string    `json:"note"`
	UpdatedAt time.Time `json:"updated_at"`
}

type ExportSentence struct {
	ID          int64     `json:"id"`
	WordID      *int64    `json:"word_id"`
	NL          string    `json:"nl"`
	EN          string    `json:"en"`
	ZH          string    `json:"zh,omitempty"`
	SourceType  string    `json:"source_type"`
	SourceTitle string    `json:"source_title,omitempty"`
	SourceURL   string    `json:"source_url,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
}

type ClozeBlank struct {
	Start  int    `json:"start"`
	End    int    `json:"end"`
	Answer string `json:"answer"`
	Kind   string `json:"kind"`
}

type ClozeItem struct {
	SourceType          string       `json:"source_type"`
	SourceID            int64        `json:"source_id"`
	WordID              *int64       `json:"word_id"`
	TargetKind          string       `json:"target_kind"`
	TargetKey           string       `json:"target_key"`
	Lemma               string       `json:"lemma"`
	Article             *string      `json:"article"`
	EN                  string       `json:"en"`
	ZH                  string       `json:"zh,omitempty"`
	NL                  string       `json:"nl"`
	Blanks              []ClozeBlank `json:"blanks"`
	AudioURL            *string      `json:"audio_url"`
	PromptHash          string       `json:"prompt_hash"`
	DegradedSingleBlank bool         `json:"degraded_single_blank"`
}

type ClozePracticeResult struct {
	Items []ClozeItem `json:"items"`
}

func clozeItem(item domainstudy.ClozeItem) ClozeItem {
	return ClozeItem{SourceType: item.SourceType, SourceID: item.SourceID, WordID: item.WordID, TargetKind: item.TargetKind,
		TargetKey: item.TargetKey, Lemma: item.Lemma, Article: item.Article, EN: item.EN, ZH: item.ZH, NL: item.NL, AudioURL: item.AudioURL,
		PromptHash: item.PromptHash, DegradedSingleBlank: item.DegradedSingleBlank,
		Blanks: mapSlice(item.Blanks, func(b domainstudy.ClozeBlank) ClozeBlank { return ClozeBlank(b) })}
}
