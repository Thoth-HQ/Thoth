package domainstudy

import "time"

type DayWindow struct {
	Date       string
	Start, End time.Time
}

type HomeSummary struct {
	ActiveDeck     ActiveDeck
	LearnRemaining int
	ReviewDue      int
	TodayLearned   int
	TodayReviewed  int
	CheckedInToday bool
	StreakDays     int
}

type Checkin struct {
	Date          string
	LearnedCount  int
	ReviewedCount int
}

type Totals struct {
	Learned   int
	Mastered  int
	Favorites int
}

type StatsSummary struct {
	Checkins   []Checkin
	StreakDays int
	Totals     Totals
	Decks      []DeckSummary
}
