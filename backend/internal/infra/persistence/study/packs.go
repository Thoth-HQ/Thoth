package infrastudy

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
	"thoth/backend/internal/infra/packs"
)

func (r *CatalogRepository) PacksManifest(ctx context.Context, userID int64) ([]domainstudy.PackInfo, error) {
	rows, err := r.queries.ListPacks(ctx, userID)
	if err != nil {
		return nil, err
	}
	var meta map[string]infrapacks.Entry
	identityMatched := false
	staticHits := 0
	root, err := os.OpenRoot(r.packsDir)
	if err == nil {
		defer func(root *os.Root) { _ = root.Close() }(root)
		manifest, _ := infrapacks.ReadManifest(root)
		meta = make(map[string]infrapacks.Entry, len(manifest.Packs))
		for _, entry := range manifest.Packs {
			meta[infrapacks.Filename(entry.Slug, entry.Version)] = entry
		}
		if manifest.Identity != "" {
			identity, idErr := r.queries.PackIdentity(ctx)
			identityMatched = idErr == nil && identity == manifest.Identity
			if !identityMatched {
				root = nil
				meta = nil
			}
		}
	}
	packs := make([]domainstudy.PackInfo, len(rows))
	for i, row := range rows {
		packs[i] = domainstudy.PackInfo{DeckID: row.ID, Slug: row.Slug, Name: row.Name, Series: row.Series, Level: row.Level,
			IsPublic: row.IsPublic, ContentVersion: int(row.ContentVersion), WordCount: int(row.WordCount), PackURL: fmt.Sprintf("/api/decks/%d/pack", row.ID)}
		if root == nil || !row.IsPublic || !infrapacks.ValidSlug(row.Slug) {
			continue
		}
		name := infrapacks.Filename(row.Slug, int(row.ContentVersion))
		stat, err := root.Stat(name)
		if err != nil || !stat.Mode().IsRegular() {
			continue
		}
		entry, hasMeta := meta[name]
		if hasMeta && ((entry.DeckID != 0 && entry.DeckID != row.ID) ||
			(entry.WordCount != nil && *entry.WordCount != 0 && *entry.WordCount != row.WordCount) ||
			(entry.Bytes != nil && *entry.Bytes != stat.Size())) {
			continue
		}
		staticHits++
		packs[i].PackURL = "/packs/" + name
		packs[i].SHA256, packs[i].Bytes = entry.SHA256, entry.Bytes
	}
	slog.DebugContext(ctx, "packs manifest resolved", "total_decks", len(rows), "static_hits", staticHits, "api_fallbacks", len(rows)-staticHits, "identity_matched", identityMatched)
	return packs, nil
}

func (r *CatalogRepository) DeckPack(ctx context.Context, userID, deckID int64, cached func(int) bool) (domainstudy.DeckPack, error) {
	var pack domainstudy.DeckPack
	var rows []sqlcdb.ListPackWordsRow
	// Version and membership must come from the same snapshot during concurrent edits.
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(ctx, r.pool, options, func(tx pgx.Tx) error {
		q := r.queries.WithTx(tx)
		deck, err := q.FindPack(ctx, sqlcdb.FindPackParams{UserID: userID, DeckID: deckID})
		if errors.Is(err, pgx.ErrNoRows) {
			return domainstudy.ErrNotFound
		}
		if err != nil {
			return err
		}
		pack = domainstudy.DeckPack{DeckID: deckID, Slug: deck.Slug, ContentVersion: int(deck.ContentVersion)}
		if cached != nil && cached(pack.ContentVersion) {
			pack.NotModified = true
			return nil
		}
		rows, err = q.ListPackWords(ctx, sqlcdb.ListPackWordsParams{UserID: userID, DeckID: deckID})
		return err
	})
	if err == nil {
		slog.DebugContext(ctx, "deck pack loaded", "deck_id", deckID, "content_version", pack.ContentVersion, "not_modified", pack.NotModified, "word_count", len(rows))
	}
	if err != nil || pack.NotModified {
		return pack, err
	}
	pack.Words = make([]domainstudy.PackWord, len(rows))
	for i, row := range rows {
		word, err := lexicalWord(row.Word)
		if err != nil {
			return domainstudy.DeckPack{}, err
		}
		pack.Words[i] = domainstudy.PackWord{Word: word, Section: row.Section}
	}
	return pack, nil
}
