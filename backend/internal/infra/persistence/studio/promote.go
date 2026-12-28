package infrapersistencestudio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	db "thoth/backend/internal/db/sqlc"
	d "thoth/backend/internal/domain/studio"
)

func deck(ctx context.Context, q *db.Queries, uid int64, id *int64) (db.StudioDeckRow, error) {
	if err := q.LockUserDeckSettings(ctx, uid); err != nil {
		return db.StudioDeckRow{}, err
	}
	if id == nil {
		if err := q.LockStudioDefault(ctx, uid); err != nil {
			return db.StudioDeckRow{}, err
		}
	}
	row, err := q.StudioDeck(ctx, db.StudioDeckParams{UserID: uid, DeckID: id})
	if id == nil && errors.Is(err, pgx.ErrNoRows) {
		row.Name = "Studio"
		row.ID, err = q.CreateCustomDeck(ctx, db.CreateCustomDeckParams{Slug: fmt.Sprintf("studio-%d", uid), Name: row.Name, Description: "Words saved from Thoth Studio", Level: "mixed", UserID: uid})
		if err == nil {
			err = q.UpsertUserDeckSettings(ctx, db.UpsertUserDeckSettingsParams{UserID: uid, DeckID: row.ID, IsActive: new(false)})
		}
	}
	if row.IsPublic {
		return row, d.ErrPublicDeck
	}
	return row, err
}

func card(entry db.DictEntry) (db.InsertStudioWordParams, error) {
	var entries []struct {
		POS    string
		Senses []string
	}
	if len(entry.Entries) > 0 {
		if err := json.Unmarshal(entry.Entries, &entries); err != nil {
			return db.InsertStudioWordParams{}, err
		}
	}
	poses := []string{}
	if entry.POS != nil && *entry.POS != "" {
		poses = append(poses, *entry.POS)
	}
	senses := []map[string]string{}
	for _, e := range entries {
		if e.POS != "" && !slices.Contains(poses, e.POS) {
			poses = append(poses, e.POS)
		}
		for _, s := range e.Senses {
			if s = strings.TrimSpace(s); s != "" {
				senses = append(senses, map[string]string{"en": s, "pos": e.POS})
			}
		}
	}
	if len(senses) == 0 && entry.ENMeaning != nil {
		senses = append(senses, map[string]string{"en": *entry.ENMeaning})
	}
	p, err := json.Marshal(poses)
	if err != nil {
		return db.InsertStudioWordParams{}, err
	}
	s, err := json.Marshal(senses)
	return db.InsertStudioWordParams{Lemma: entry.Lemma, IPA: entry.IPA, POS: entry.POS, Article: entry.Article, Poses: p, Senses: s}, err
}

func word(ctx context.Context, q *db.Queries, token string) (d.Word, bool, error) {
	row, err := q.StudioWord(ctx, token)
	if !errors.Is(err, pgx.ErrNoRows) {
		return d.Word(row), false, err
	}
	entry, err := q.StudioDictionary(ctx, token)
	if err != nil {
		return d.Word{}, false, err
	}
	row, err = q.StudioWord(ctx, entry.Lemma)
	if !errors.Is(err, pgx.ErrNoRows) {
		return d.Word(row), false, err
	}
	params, err := card(entry)
	if err != nil {
		return d.Word{}, false, err
	}
	_, err = q.InsertStudioWord(ctx, params)
	created := err == nil
	if !created && !errors.Is(err, pgx.ErrNoRows) {
		return d.Word{}, false, err
	}
	row, err = q.StudioWord(ctx, entry.Lemma)
	return d.Word(row), created, err
}

func (r *Repository) Promote(ctx context.Context, uid int64, in d.Promotion) (d.Result, error) {
	var out d.Result
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		q := r.q.WithTx(tx)
		target, err := deck(ctx, q, uid, in.DeckID)
		if err != nil {
			return err
		}
		out.DeckID, out.DeckName = target.ID, target.Name
		out.Word, out.Created, err = word(ctx, q, in.Lemma)
		if err != nil {
			return err
		}
		n, err := q.AddStudioWord(ctx, db.AddStudioWordParams{DeckID: target.ID, WordID: out.Word.ID})
		if err != nil {
			return err
		}
		if n > 0 {
			out.Added = true
			if _, err = q.BumpDeckVersion(ctx, db.BumpDeckVersionParams{UserID: uid, DeckID: target.ID}); err != nil {
				return err
			}
		}
		if s := in.Sentence; s != nil {
			if err = q.SaveStudioSentence(ctx, db.SaveStudioSentenceParams{UserID: uid, WordID: &out.Word.ID, Nl: s.NL, EN: s.EN, SourceTitle: s.SourceTitle, SourceURL: s.SourceURL, Lemma: out.Word.Lemma}); err != nil {
				return err
			}
			row, err := q.StudioSentence(ctx, db.StudioSentenceParams{UserID: uid, Nl: s.NL})
			if err != nil {
				return err
			}
			out.Saved = &d.Sentence{ID: row.ID, NL: row.Nl, SourceType: row.SourceType, SourceTitle: row.SourceTitle, SourceURL: row.SourceURL}
		}
		return nil
	})
	return out, missing(err)
}
