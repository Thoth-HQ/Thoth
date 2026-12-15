package domaindictionary

import "context"

type Repository interface {
	LookupToken(ctx context.Context, primary, fallback string) (Entry, error)
	FindWordAudio(ctx context.Context, lemma string) (string, error)
}
