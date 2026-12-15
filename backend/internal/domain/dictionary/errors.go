package domaindictionary

import "errors"

var (
	ErrInvalidInput   = errors.New("invalid lookup input")
	ErrNotFound       = errors.New("lemma not found")
	ErrTTSUnavailable = errors.New("speech synthesis unavailable")
)
