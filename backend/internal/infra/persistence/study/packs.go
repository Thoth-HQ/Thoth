package infrastudy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"

	"github.com/jackc/pgx/v5"

	"thoth/backend/internal/db/sqlc"
	"thoth/backend/internal/domain/study"
)

var packSlug = regexp.MustCompile("^[a-z0-9-]+$")

type staticPack struct {
	Slug    string `json:"slug"`
	Version int    `json:"content_version"`
	SHA256  string `json:"sha256"`
	Bytes   *int64 `json:"bytes"`
}

func packFilename(slug string, version int) string {
	return fmt.Sprintf("%s.v%d.json", slug, version)
}

func staticMetadata(root *os.Root) map[string]staticPack {
	info, err := root.Stat("manifest.json")
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	data, err := root.ReadFile("manifest.json")
	var manifest struct {
		Packs []staticPack `json:"packs"`
	}
	if err != nil || json.Unmarshal(data, &manifest) != nil {
		return nil
	}
	index := make(map[string]staticPack, len(manifest.Packs))
	for _, pack := range manifest.Packs {
		index[packFilename(pack.Slug, pack.Version)] = pack
	}
	return index
}

func (r *CatalogRepository) PacksManifest(ctx context.Context, userID int64) ([]domainstudy.PackInfo, error) {
	rows, err := r.queries.ListPacks(ctx, userID)
	if err != nil {
		return nil, err
	}
	var meta map[string]staticPack
	root, err := os.OpenRoot(r.packsDir)
	if err == nil {
		defer root.Close()
		meta = staticMetadata(root)
	}
	packs := make([]domainstudy.PackInfo, len(rows))
	for i, row := range rows {
		packs[i] = domainstudy.PackInfo{DeckID: row.ID, Slug: row.Slug, Name: row.Name, Series: row.Series, Level: row.Level,
			IsPublic: row.IsPublic, ContentVersion: int(row.ContentVersion), WordCount: int(row.WordCount), PackURL: fmt.Sprintf("/api/decks/%d/pack", row.ID)}
		if root == nil || !row.IsPublic || !packSlug.MatchString(row.Slug) {
			continue
		}
		name := packFilename(row.Slug, int(row.ContentVersion))
		if stat, err := root.Stat(name); err == nil && stat.Mode().IsRegular() {
			packs[i].PackURL = "/packs/" + name
			packs[i].SHA256, packs[i].Bytes = meta[name].SHA256, meta[name].Bytes
		}
	}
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
