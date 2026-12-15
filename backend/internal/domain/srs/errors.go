package domainsrs

import "errors"

var (
	ErrInvalidRating = errors.New("invalid rating")
	ErrInvalidCard   = errors.New("invalid card")
)
