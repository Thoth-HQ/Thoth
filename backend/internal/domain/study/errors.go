package domainstudy

import "errors"

var (
	ErrInvalidInput      = errors.New("invalid study input")
	ErrNotFound          = errors.New("word or deck not found")
	ErrWordMastered      = errors.New("word already mastered")
	ErrNotDue            = errors.New("word not due for review")
	ErrDailyLimitReached = errors.New("daily new limit reached")
	ErrNotLearned        = errors.New("word not learned")
	ErrConflict          = errors.New("idempotency key already used for another operation")
)
