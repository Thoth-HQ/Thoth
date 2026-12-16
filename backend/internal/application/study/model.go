package applicationstudy

import (
	"time"

	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

type GraduateInput struct {
	UserID, WordID int64
	HadErrors      bool
	DurationMS     *int
	OccurredAt     time.Time
	OperationKey   string
}

type ReviewInput struct {
	UserID, WordID int64
	Rating         domainsrs.Rating
	DurationMS     *int
	AllowEarly     bool
	OccurredAt     time.Time
	OperationKey   string
}

type LearnItem struct {
	Word    domainstudy.Word
	Choices []domainstudy.Choice
}

type LearnSessionResult struct {
	Deck                    domainstudy.ActiveDeck
	HideArticleBeforeAnswer bool
	DailyNewLimit           int
	TodayLearned            int
	Items                   []LearnItem
}

type ReviewItem struct {
	Word      domainstudy.Word
	Intervals domainsrs.Preview
}

type ReviewSessionResult struct {
	DailyReviewLimit int
	TodayReviewed    int
	Items            []ReviewItem
}

type WordListResult struct {
	Items []domainstudy.Word
	Total int
	Page  int
	Limit int
}
