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
	Preferences    Preferences
}

type Checkin struct {
	Date          string
	LearnedCount  int
	ReviewedCount int
	StudySeconds  int
}

type Totals struct {
	Learned           int
	Mastered          int
	Favorites         int
	Weak              int
	Notes             int
	Sentences         int
	Mistakes          int
	TodayStudySeconds int
}

type StatsSummary struct {
	Checkins    []Checkin
	StreakDays  int
	Preferences Preferences
	Totals      Totals
	Decks       []DeckSummary
}
