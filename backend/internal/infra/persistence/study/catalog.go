package infrastudy

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/persistence"
)

type CatalogRepository struct {
	pool     *pgxpool.Pool
	packsDir string
	queries  *sqlcdb.Queries
}

var _ domainstudy.CatalogRepository = (*CatalogRepository)(nil)

func NewCatalog(db *pgxpool.Pool, packsDir string) *CatalogRepository {
	return &CatalogRepository{queries: sqlcdb.New(db), pool: db, packsDir: packsDir}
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

func (r *CatalogRepository) DeckAccessible(ctx context.Context, userID, deckID int64) (bool, error) {
	return r.queries.DeckAccessible(ctx, sqlcdb.DeckAccessibleParams{UserID: userID, DeckID: deckID})
}

func (r *CatalogRepository) NewDeckWords(ctx context.Context, userID, deckID int64, remaining int) ([]domainstudy.LearnQuestion, error) {
	rows, err := r.queries.ListNewDeckWords(ctx, sqlcdb.ListNewDeckWordsParams{UserID: userID, DeckID: deckID, Remaining: infrapersistence.Count(remaining)})
	if err != nil {
		return nil, err
	}
	questions := make([]domainstudy.LearnQuestion, len(rows))
	for i, row := range rows {
		word, err := mapWord(learnWordRow(row))
		if err != nil {
			return nil, err
		}
		questions[i] = domainstudy.LearnQuestion{Word: word, EN: row.EN, ZH: row.ZH, Excluded: row.Excluded}
	}
	return questions, nil
}

func (r *CatalogRepository) Distractors(ctx context.Context, userID, deckID int64, exhaustive bool) ([]domainstudy.Candidate, error) {
	var deckLimit, globalLimit *int32
	if !exhaustive {
		deckLimit, globalLimit = new(int32(250)), new(int32(150))
	}
	deck, err := r.queries.ListDeckDistractors(ctx, sqlcdb.ListDeckDistractorsParams{CandidateLimit: deckLimit, UserID: userID, DeckID: deckID})
	if err != nil {
		return nil, err
	}
	global, err := r.queries.ListGlobalDistractors(ctx, globalLimit)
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
