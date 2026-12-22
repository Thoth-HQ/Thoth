package domainstudy

import (
	"time"

	"thoth/backend/internal/domain/srs"
)

type ProgressSnapshot struct {
	SyncSeq           int64
	WordID            int64
	Status            string
	DueAt             *time.Time
	Reps              int
	Lapses            int
	ConsecutiveLapses int
	CardJSON          []byte
}

type WordFlagsPatch struct {
	IsFavorite *bool
	Mastered   *bool
}

type WordFlagsResult struct {
	SyncSeq    int64
	WordID     int64
	Status     string
	IsFavorite bool
}

type GraduateResult struct {
	Replayed         bool
	SyncSeq          int64
	WordID           int64
	Status           string
	DueAt            time.Time
	Reps             int
	Lapses           int
	AlreadyGraduated bool
}

type ReviewResult struct {
	Replayed          bool
	ConsecutiveLapses int
	SyncSeq           int64
	Intervals         *domainsrs.Preview
	AlreadyReviewed   bool
	WordID            int64
	Status            string
	DueAt             time.Time
	Reps              int
	Lapses            int
}

type ProgressItem struct {
	WordID                          int64
	Status                          string
	IsFavorite                      bool
	DueAt                           *time.Time
	Reps, Lapses, ConsecutiveLapses int
	SyncSeq                         int64
	UpdatedAt                       time.Time
}

func ValidatePull(sinceSeq int64, limit int) error {
	if sinceSeq < 0 || limit < 1 || limit > 1000 {
		return ErrInvalidInput
	}
	return nil
}
