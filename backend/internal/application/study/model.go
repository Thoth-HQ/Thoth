package applicationstudy

import (
	"time"

	"thoth/backend/internal/domain/srs"
	"thoth/backend/internal/domain/study"
)

type GraduateInput struct {
	DeckID, SessionVersion int64
	UserID, WordID         int64
	HadErrors              bool
	DurationMS             *int
	OccurredAt             time.Time
	OperationKey           string
}

type ReviewInput struct {
	ScheduleVersion int64
	UserID, WordID  int64
	Rating          domainsrs.Rating
	DurationMS      *int
	OccurredAt      time.Time
	OperationKey    string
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
	ScheduleVersion int64
	Word            domainstudy.Word
	Intervals       domainsrs.Preview
}

type ReviewSessionResult struct {
	TodayReviewed int
	Items         []ReviewItem
}

type WordListResult struct {
	Items []domainstudy.Word
	Total int
	Page  int
	Limit int
}
