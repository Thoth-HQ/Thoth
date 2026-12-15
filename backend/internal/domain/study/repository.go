package domainstudy

import (
	"context"
	"time"

	"thoth/backend/internal/domain/srs"
)

type CatalogRepository interface {
	ListDecks(ctx context.Context, userID int64) ([]DeckSummary, error)
	DeckAccessible(ctx context.Context, userID, deckID int64) (bool, error)
	PacksManifest(ctx context.Context, userID int64) ([]PackInfo, error)
	DeckPack(ctx context.Context, userID, deckID int64, cached func(int) bool) (DeckPack, error)
	NewDeckWords(ctx context.Context, userID, deckID int64, remaining int) ([]LearnQuestion, error)
	Distractors(ctx context.Context, userID, deckID int64) ([]Candidate, error)
}

type Operation struct {
	UserID, WordID int64
	OccurredAt     time.Time
	Day            DayWindow
	OperationKey   string
}

type ReviewQueueQuery struct {
	Compact                     bool
	UserID                      int64
	DeckID                      *int64
	OccurredAt                  time.Time
	Day                         DayWindow
	Remaining, DailyReviewLimit int
}

type ProgressRepository interface {
	CreateDeck(ctx context.Context, userID int64, deck CustomDeck) (DeckSummary, error)
	DeleteDeck(ctx context.Context, userID, deckID int64) error
	RemoveFromShelf(ctx context.Context, userID, deckID int64) error
	SetDeckWord(ctx context.Context, userID, deckID, wordID int64, section *string) (int, error)
	PullProgress(ctx context.Context, userID, sinceSeq int64, limit int) ([]ProgressItem, error)
	EnsureActiveDeck(ctx context.Context, userID int64) (ActiveDeck, error)
	UpdateDeckSettings(ctx context.Context, userID, deckID int64, patch DeckSettingsPatch) (DeckSummary, error)
	GraduateLearn(ctx context.Context, op Operation, hadErrors bool, engine *domainsrs.Engine) (GraduateResult, error)
	SubmitReview(ctx context.Context, op Operation, rating domainsrs.Rating, engine *domainsrs.Engine) (ReviewResult, error)
	ReviewQueue(ctx context.Context, query ReviewQueueQuery) ([]ReviewCandidate, error)
	UpdateWordFlags(ctx context.Context, userID, wordID int64, patch WordFlagsPatch, occurredAt time.Time) (WordFlagsResult, error)
	ListWords(ctx context.Context, userID int64, filter string, deckID *int64, page, limit int) ([]Word, int, error)
	Today(ctx context.Context, userID int64, date string) (Checkin, error)
	StreakDays(ctx context.Context, userID int64, date string) (int, error)
	CountHomeBounded(ctx context.Context, userID, deckID int64, now time.Time, learnCap, reviewCap int) (learnRemaining, reviewDue int, err error)
	Checkins(ctx context.Context, userID int64, date string, days int) ([]Checkin, error)
	Totals(ctx context.Context, userID int64) (Totals, error)
}
