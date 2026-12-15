package infratts

import (
	"context"

	"thoth/backend/internal/domain/dictionary"
)

type NoopProvider struct{}

func (NoopProvider) Synthesize(context.Context, string) ([]byte, error) {
	return nil, domaindictionary.ErrTTSUnavailable
}
