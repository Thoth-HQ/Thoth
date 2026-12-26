package infrastudy

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
)

func loadDeckSummary(ctx context.Context, q *sqlcdb.Queries, userID, deckID int64) (domainstudy.DeckSummary, error) {
	rows, err := q.ListDecks(ctx, sqlcdb.ListDecksParams{UserID: userID, DeckID: &deckID})
	if err != nil {
		return domainstudy.DeckSummary{}, err
	}
	if len(rows) != 1 {
		return domainstudy.DeckSummary{}, domainstudy.ErrNotFound
	}
	return deckSummary(rows[0]), nil
}

func (r *ProgressRepository) CreateDeck(ctx context.Context, userID int64, deck domainstudy.CustomDeck) (domainstudy.DeckSummary, error) {
	var result domainstudy.DeckSummary
	var suffix [8]byte
	rand.Read(suffix[:])
	slug := fmt.Sprintf("user-%d-%x", userID, suffix)
	err := r.transaction(ctx, func(q *sqlcdb.Queries) error {
		if err := q.LockUserDeckSettings(ctx, userID); err != nil {
			return err
		}
		id, err := q.CreateCustomDeck(ctx, sqlcdb.CreateCustomDeckParams{UserID: userID, Slug: slug, Name: deck.Name, Description: deck.Description, Level: deck.Level})
		if err != nil {
			return err
		}
		if err := q.UpsertUserDeckSettings(ctx, sqlcdb.UpsertUserDeckSettingsParams{UserID: userID, DeckID: id, IsActive: new(false)}); err != nil {
			return err
		}
		result, err = loadDeckSummary(ctx, q, userID, id)
		return err
	})
	return result, err
}

func lockMembership(ctx context.Context, q *sqlcdb.Queries, userID, deckID int64) (sqlcdb.FindDeckMembershipRow, error) {
	if err := q.LockUserDeckSettings(ctx, userID); err != nil {
		return sqlcdb.FindDeckMembershipRow{}, err
	}
	row, err := q.FindDeckMembership(ctx, sqlcdb.FindDeckMembershipParams{UserID: userID, DeckID: deckID})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, domainstudy.ErrNotFound
	}
	return row, err
}

func activateFallback(ctx context.Context, q *sqlcdb.Queries, userID, excludedID int64) error {
	return q.ActivateFallbackDeck(ctx, sqlcdb.ActivateFallbackDeckParams{UserID: userID, ExcludedID: excludedID})
}

func replaceActiveDeck(ctx context.Context, q *sqlcdb.Queries, userID, deckID int64) error {
	if err := activateFallback(ctx, q, userID, deckID); err != nil {
		return err
	}
	return q.BumpLearnSessionVersion(ctx, userID)
}

func (r *ProgressRepository) DeleteDeck(ctx context.Context, userID, deckID int64) error {
	return r.transaction(ctx, func(q *sqlcdb.Queries) error {
		row, err := lockMembership(ctx, q, userID, deckID)
		if err != nil {
			return err
		}
		if row.OwnerUserID == nil || *row.OwnerUserID != userID {
			return domainstudy.ErrNotFound
		}
		if row.IsActive {
			if err := q.UpsertUserDeckSettings(ctx, sqlcdb.UpsertUserDeckSettingsParams{UserID: userID, DeckID: deckID, IsActive: new(false)}); err != nil {
				return err
			}
			if err := replaceActiveDeck(ctx, q, userID, deckID); err != nil {
				return err
			}
		}
		return q.DeleteCustomDeck(ctx, sqlcdb.DeleteCustomDeckParams{UserID: userID, DeckID: deckID})
	})
}

func (r *ProgressRepository) RemoveFromShelf(ctx context.Context, userID, deckID int64) error {
	return r.transaction(ctx, func(q *sqlcdb.Queries) error {
		row, err := lockMembership(ctx, q, userID, deckID)
		if err != nil {
			return err
		}
		if err := domainstudy.ValidateShelfRemoval(row.OwnerUserID != nil); err != nil {
			return err
		}
		if err := q.RemoveShelfDeck(ctx, sqlcdb.RemoveShelfDeckParams{UserID: userID, DeckID: deckID}); err != nil {
			return err
		}
		if row.IsActive {
			return replaceActiveDeck(ctx, q, userID, deckID)
		}
		return nil
	})
}

func (r *ProgressRepository) SetDeckWord(ctx context.Context, userID, deckID, wordID int64, section *string) (int, error) {
	var version int32
	err := r.transaction(ctx, func(q *sqlcdb.Queries) error {
		row, err := lockMembership(ctx, q, userID, deckID)
		if err != nil {
			return err
		}
		if row.OwnerUserID == nil || *row.OwnerUserID != userID {
			return domainstudy.ErrNotFound
		}
		version = row.ContentVersion
		if section == nil {
			if err := q.ClearCapturedDeckWord(ctx, sqlcdb.ClearCapturedDeckWordParams{UserID: userID, AddedDeckID: &deckID, WordID: &wordID}); err != nil {
				return err
			}
			_, err = q.DeleteDeckWord(ctx, sqlcdb.DeleteDeckWordParams{DeckID: deckID, WordID: wordID})
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
		} else {
			exists, err := q.WordExists(ctx, wordID)
			if err != nil {
				return err
			}
			if !exists {
				return domainstudy.ErrNotFound
			}
			changed, err := q.UpsertDeckWord(ctx, sqlcdb.UpsertDeckWordParams{DeckID: deckID, WordID: wordID, Section: *section})
			if err != nil || changed == 0 {
				return err
			}
		}
		version, err = q.BumpDeckVersion(ctx, sqlcdb.BumpDeckVersionParams{UserID: userID, DeckID: deckID})
		return err
	})
	return int(version), err
}
