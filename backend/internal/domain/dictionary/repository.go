package domaindictionary

import "context"

type Repository interface {
	SearchDictionary(ctx context.Context, query, prefix string, limit int) ([]SearchMatch, error)
	FindUserWordFavorite(ctx context.Context, userID, wordID int64) (bool, error)
	LookupToken(ctx context.Context, primary, fallback string) (Entry, error)
	FindWordAudio(ctx context.Context, lemma string) (string, error)
}
