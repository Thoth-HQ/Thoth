package applicationstudy

import (
	"context"
	"time"

	"thoth/backend/internal/domain/study"
)

func (s *Service) CreateDeck(ctx context.Context, userID int64, input domainstudy.CustomDeck) (domainstudy.DeckSummary, error) {
	deck, err := input.Normalize()
	if err != nil {
		return domainstudy.DeckSummary{}, err
	}
	return s.progress.CreateDeck(ctx, userID, deck)
}

func (s *Service) DeleteDeck(ctx context.Context, userID, deckID int64) error {
	if deckID <= 0 {
		return domainstudy.ErrInvalidInput
	}
	return s.progress.DeleteDeck(ctx, userID, deckID)
}

func (s *Service) RemoveFromShelf(ctx context.Context, userID, deckID int64) error {
	if deckID <= 0 {
		return domainstudy.ErrInvalidInput
	}
	return s.progress.RemoveFromShelf(ctx, userID, deckID)
}

// A nil section removes membership. An empty section keeps the word without a label.
func (s *Service) SetDeckWord(ctx context.Context, userID, deckID, wordID int64, section *string) (int, error) {
	if deckID <= 0 || wordID <= 0 {
		return 0, domainstudy.ErrInvalidInput
	}
	if section != nil {
		value, err := domainstudy.NormalizeSection(*section)
		if err != nil {
			return 0, err
		}
		section = &value
	}
	return s.progress.SetDeckWord(ctx, userID, deckID, wordID, section)
}

func (s *Service) PacksManifest(ctx context.Context, userID int64) ([]domainstudy.PackInfo, error) {
	return s.catalog.PacksManifest(ctx, userID)
}

func (s *Service) DeckPack(ctx context.Context, userID, deckID int64, cached func(int) bool) (domainstudy.DeckPack, error) {
	if deckID <= 0 {
		return domainstudy.DeckPack{}, domainstudy.ErrInvalidInput
	}
	return s.catalog.DeckPack(ctx, userID, deckID, cached)
}

type PullResult struct {
	Items      []domainstudy.ProgressItem
	NextSeq    int64
	HasMore    bool
	ServerTime time.Time
}

func (s *Service) PullProgress(ctx context.Context, userID, sinceSeq int64, limit int) (PullResult, error) {
	if err := domainstudy.ValidatePull(sinceSeq, limit); err != nil {
		return PullResult{}, err
	}
	rows, err := s.progress.PullProgress(ctx, userID, sinceSeq, limit+1)
	if err != nil {
		return PullResult{}, err
	}
	result := PullResult{Items: rows, NextSeq: sinceSeq, HasMore: len(rows) > limit, ServerTime: s.now().UTC()}
	if result.HasMore {
		result.Items = rows[:limit]
	}
	if n := len(result.Items); n > 0 {
		result.NextSeq = result.Items[n-1].SyncSeq
	}
	return result, nil
}
