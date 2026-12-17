package infrastudy

import (
	"slices"
	"testing"

	"thoth/backend/internal/db/sqlc"
)

func TestExportIsolationAndScopes(t *testing.T) {
	s := testService(t)
	a, b := user(t, s), user(t, s)
	ctx := t.Context()
	for _, uid := range []int64{a, b} {
		note := "mine"
		if uid == b {
			note = "private"
		}
		_, err := s.pool.Exec(ctx, `INSERT INTO user_word_notes(user_id,word_id,note) SELECT $1,id,$2 FROM words WHERE lemma='eten'`, uid, note)
		check(t, err)
		_, err = s.pool.Exec(ctx, `INSERT INTO user_favorite_examples(user_id,nl) VALUES($1,$2)`, uid, note)
		check(t, err)
	}
	_, err := s.pool.Exec(ctx, `INSERT INTO user_progress(user_id,word_id,status,is_favorite,lapses,consecutive_lapses)
 SELECT $1,id,CASE lemma WHEN 'eten' THEN 'learned' WHEN 'leven' THEN 'mastered' ELSE 'new' END,lemma='fiets',
 CASE WHEN lemma='leven' THEN 3 ELSE 0 END,CASE WHEN lemma='eten' THEN 2 ELSE 0 END
 FROM words WHERE lemma IN ('eten','leven','fiets','wagen')`, a)
	check(t, err)
	_, err = s.pool.Exec(ctx, `INSERT INTO user_progress(user_id,word_id,is_favorite) SELECT $1,id,true FROM words WHERE lemma='wagen'`, b)
	check(t, err)
	for scope, want := range map[string][]string{"all": {"eten", "fiets", "leven"}, "favorites": {"fiets"}, "learned": {"eten"}, "weak": {"eten"}, "mastered": {"leven"}, "notes": {}, "sentences": {}} {
		result, err := s.Export(ctx, a, scope)
		check(t, err)
		var got []string
		for _, w := range result.Words {
			got = append(got, w.Lemma)
			if w.Lemma == "eten" && (w.Note != "mine" || w.EN != "to eat" || w.NL == "") {
				t.Fatal(w)
			}
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Fatal(scope, got)
		}
		if scope == "all" || scope == "notes" {
			if len(result.Notes) != 1 || result.Notes[0].Note != "mine" {
				t.Fatal(scope, result.Notes)
			}
		} else if len(result.Notes) > 0 {
			t.Fatal(scope)
		}
		if scope == "all" || scope == "sentences" {
			if len(result.Sentences) != 1 || result.Sentences[0].NL != "mine" || result.Sentences[0].WordID != nil {
				t.Fatal(scope, result.Sentences)
			}
		} else if len(result.Sentences) > 0 {
			t.Fatal(scope)
		}
	}
	other, err := s.Export(ctx, b, "all")
	check(t, err)
	if len(other.Words) != 1 || other.Words[0].Lemma != "wagen" || !other.Words[0].IsFavorite || other.Words[0].Note != "" {
		t.Fatal(other.Words)
	}
	if len(other.Notes) != 1 || other.Notes[0].Lemma != "eten" || other.Notes[0].Note != "private" {
		t.Fatal(other.Notes)
	}
	if len(other.Sentences) != 1 || other.Sentences[0].NL != "private" {
		t.Fatal(other.Sentences)
	}
	for scope, want := range map[string]struct {
		words     []string
		notes     int
		sentences int
	}{
		"favorites": {[]string{"wagen"}, 0, 0},
		"learned":   {nil, 0, 0},
		"mastered":  {nil, 0, 0},
		"weak":      {nil, 0, 0},
		"notes":     {nil, 1, 0},
		"sentences": {nil, 0, 1},
	} {
		result, err := s.Export(ctx, b, scope)
		check(t, err)
		var got []string
		for _, word := range result.Words {
			got = append(got, word.Lemma)
		}
		if !slices.Equal(got, want.words) || len(result.Notes) != want.notes || len(result.Sentences) != want.sentences {
			t.Fatal(scope, result)
		}
	}
	notesExport, err := s.Export(ctx, b, "notes")
	check(t, err)
	if len(notesExport.Notes) != 1 || notesExport.Notes[0].Note != "private" {
		t.Fatal(notesExport.Notes)
	}
	sentencesExport, err := s.Export(ctx, b, "sentences")
	check(t, err)
	if len(sentencesExport.Sentences) != 1 || sentencesExport.Sentences[0].NL != "private" {
		t.Fatal(sentencesExport.Sentences)
	}
}

func TestExportLimitCapsAt10000(t *testing.T) {
	s := testService(t)
	ctx := t.Context()
	tx, err := s.pool.Begin(ctx)
	check(t, err)
	defer tx.Rollback(ctx)
	var uid int64
	check(t, tx.QueryRow(ctx, `INSERT INTO users(email,password_hash) VALUES('export-cap-' || txid_current() || '@example.invalid','!') RETURNING id`).Scan(&uid))
	_, err = tx.Exec(ctx, `INSERT INTO words(lemma,senses,examples)
SELECT 'zzcap' || n, '[{"en":"cap","nl":"cap"}]'::jsonb, '[]'::jsonb FROM generate_series(1, 10005) AS n`)
	check(t, err)
	_, err = tx.Exec(ctx, `INSERT INTO user_progress(user_id,word_id,status,is_favorite)
SELECT $1, id, 'learned', TRUE FROM words WHERE lemma LIKE 'zzcap%'`, uid)
	check(t, err)
	_, err = tx.Exec(ctx, `INSERT INTO user_word_notes(user_id,word_id,note)
SELECT $1, id, 'cap note' FROM words WHERE lemma LIKE 'zzcap%'`, uid)
	check(t, err)
	_, err = tx.Exec(ctx, `INSERT INTO user_favorite_examples(user_id,nl)
SELECT $1, 'cap sentence ' || n FROM generate_series(1, 10005) AS n`, uid)
	check(t, err)
	repo := &ProgressRepository{queries: sqlcdb.New(tx)}
	words, err := repo.ExportWords(ctx, uid, "learned")
	if err != nil || len(words) != 10000 {
		t.Fatal("words", len(words), err)
	}
	notes, err := repo.ExportNotes(ctx, uid)
	if err != nil || len(notes) != 10000 {
		t.Fatal("notes", len(notes), err)
	}
	sentences, err := repo.ExportSentences(ctx, uid)
	if err != nil || len(sentences) != 10000 {
		t.Fatal("sentences", len(sentences), err)
	}
}
