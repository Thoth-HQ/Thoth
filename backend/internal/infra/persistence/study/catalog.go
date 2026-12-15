package infrastudy

import (
	"context"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
)

type CatalogRepository struct {
	queries *sqlcdb.Queries
}

var _ domainstudy.CatalogRepository = (*CatalogRepository)(nil)

func NewCatalog(db sqlcdb.DBTX) *CatalogRepository {
	return &CatalogRepository{queries: sqlcdb.New(db)}
}

func (r *CatalogRepository) ListDecks(ctx context.Context, userID int64) ([]domainstudy.DeckSummary, error) {
	rows, err := r.queries.ListDecks(ctx, sqlcdb.ListDecksParams{UserID: userID})
	if err != nil {
		return nil, err
	}
	decks := make([]domainstudy.DeckSummary, len(rows))
	for i, row := range rows {
		decks[i] = deckSummary(row)
	}
	return decks, nil
}

func (r *CatalogRepository) DeckExists(ctx context.Context, deckID int64) (bool, error) {
	return r.queries.DeckExists(ctx, deckID)
}

func (r *CatalogRepository) NewDeckWords(ctx context.Context, userID, deckID int64, remaining int) ([]domainstudy.LearnQuestion, error) {
	rows, err := r.queries.ListNewDeckWords(ctx, sqlcdb.ListNewDeckWordsParams{UserID: userID, DeckID: deckID, Remaining: int32(remaining)})
	if err != nil {
		return nil, err
	}
	questions := make([]domainstudy.LearnQuestion, len(rows))
	for i, row := range rows {
		word, err := mapWord(learnWordRow(row))
		if err != nil {
			return nil, err
		}
		questions[i] = domainstudy.LearnQuestion{Word: word, EN: row.EN, Excluded: row.Excluded}
	}
	return questions, nil
}

func (r *CatalogRepository) Distractors(ctx context.Context, deckID int64) ([]domainstudy.Candidate, error) {
	deck, err := r.queries.ListDeckDistractors(ctx, deckID)
	if err != nil {
		return nil, err
	}
	global, err := r.queries.ListGlobalDistractors(ctx)
	if err != nil {
		return nil, err
	}
	pool := make([]domainstudy.Candidate, 0, len(deck)+len(global))
	inDeck := make(map[int64]bool, len(deck))
	for _, row := range deck {
		inDeck[row.WordID] = true
		pool = append(pool, candidate(row))
	}
	for _, row := range global {
		if !inDeck[row.WordID] {
			pool = append(pool, candidate(sqlcdb.ListDeckDistractorsRow(row)))
		}
	}
	return pool, nil
}
