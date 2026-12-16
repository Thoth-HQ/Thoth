package domaincorpus

import "errors"

var (
	ErrInvalidInput = errors.New("invalid corpus input")
	ErrNotFound     = errors.New("corpus word not found")
)
