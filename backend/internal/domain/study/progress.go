package domainstudy

import (
	"time"

	"thoth/backend/internal/domain/srs"
)

type ProgressSnapshot struct {
	WordID   int64
	Status   string
	DueAt    *time.Time
	Reps     int
	Lapses   int
	CardJSON []byte
}

type WordFlagsPatch struct {
	IsFavorite *bool
	Mastered   *bool
}

type WordFlagsResult struct {
	WordID     int64
	Status     string
	IsFavorite bool
}

type GraduateResult struct {
	WordID           int64
	Status           string
	DueAt            time.Time
	Reps             int
	Lapses           int
	AlreadyGraduated bool
}

type ReviewResult struct {
	Intervals       *domainsrs.Preview
	AlreadyReviewed bool
	WordID          int64
	Status          string
	DueAt           time.Time
	Reps            int
	Lapses          int
}
