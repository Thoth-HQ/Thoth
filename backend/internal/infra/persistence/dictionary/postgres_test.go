package infradictionary

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"thoth/backend/internal/application/dictionary"
	"thoth/backend/internal/domain/dictionary"
	"thoth/backend/internal/infra/database"
	"thoth/backend/internal/infra/tts"
)

func testRepository(t *testing.T) *Repository {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL is unset")
	}
	pool, err := infradatabase.Open(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return New(pool)
}

func TestLookup(t *testing.T) {
	s := applicationdictionary.New(testRepository(t), infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
	for _, tc := range []struct {
		token, lemma, pos string
		curated           bool
	}{
		{"liepen,", "lopen", "verb noun", false},
		{"liepen", "lopen", "verb noun", false},
		{"huizen", "huis", "noun verb", false},
		{"kinderen", "kind", "noun", false},
		{"opgebeld", "opbellen", "verb", true},
		{"opgebeld?", "opbellen", "verb", true},
		{"gewerkt", "werken", "verb noun", false},
		{"huis", "huis", "noun verb", false},
		{"fiets", "fiets", "noun verb", true},
		{"eten", "eten", "verb noun", true},
		{"wagen", "wagen", "noun verb", true},
		{"  «LIEPEN!» ", "lopen", "verb noun", false},
	} {
		t.Run(tc.token, func(t *testing.T) {
			r, err := s.Lookup(t.Context(), tc.token)
			if err != nil {
				t.Fatal(err)
			}
			var poses []string
			for _, entry := range r.Entries {
				poses = append(poses, entry.Pos)
				if len(entry.Senses) == 0 {
					t.Errorf("missing gloss for %s", entry.Pos)
				}
			}
			if r.Lemma != tc.lemma || r.InWords != tc.curated || strings.Join(poses, " ") != tc.pos {
				t.Fatalf("unexpected result %+v", r)
			}
			if tc.curated {
				if r.WordID == nil || len(r.Senses) == 0 || r.Senses[0].NL == "" || r.Senses[0].EN == "" || r.AudioURL != "/audio/words/"+tc.lemma+".mp3" {
					t.Errorf("missing curated content %+v", r)
				}
			} else if r.AudioURL != "" || r.WordID != nil || !slices.Equal(r.Poses, poses) {
				t.Errorf("unexpected fallback %+v", r)
			}
			if tc.token == "eten" {
				if !slices.Equal(r.Poses, []string{"verb", "noun"}) || len(r.Senses) != 2 {
					t.Fatalf("unexpected curated senses %+v", r.Senses)
				}
				verb, noun := r.Senses[0], r.Senses[1]
				if verb.Pos != "verb" || verb.IsReflexive == nil || *verb.IsReflexive || verb.Article != nil {
					t.Errorf("wrong verb metadata %+v", verb)
				}
				if noun.Pos != "noun" || noun.Article == nil || *noun.Article != "het" {
					t.Errorf("wrong noun metadata %+v", noun)
				}
			}
			if tc.token == "huizen" && !slices.Equal(r.Alternatives, []string{"huizen", "Huizen"}) {
				t.Errorf("alternatives %v", r.Alternatives)
			}
			if r.Lemma == "lopen" && len(r.Alternatives) != 0 {
				t.Errorf("stub alternatives %v", r.Alternatives)
			}
		})
	}
	if _, err := s.Lookup(t.Context(), "zzthothonbekendzz"); !errors.Is(err, domaindictionary.ErrNotFound) {
		t.Fatal(err)
	}
}

func TestLookupPunctuation(t *testing.T) {
	s := applicationdictionary.New(testRepository(t), infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
	for token, want := range map[string]string{
		"'t": "'t", "’t": "'t", "'s": "'s", "o.a.": "o.a.", "a.u.b.": "a.u.b.",
		"liepen.": "lopen", "'lopen'": "lopen",
	} {
		got, err := s.Lookup(t.Context(), token)
		if err != nil || got.Lemma != want {
			t.Errorf("%q: got %+v, %v, want %q", token, got, err, want)
		}
	}
}

func TestWordAudio(t *testing.T) {
	repo := testRepository(t)
	for _, lemma := range []string{"eten", "ETEN"} {
		if url, err := repo.FindWordAudio(t.Context(), lemma); err != nil || url != "/audio/words/eten.mp3" {
			t.Error(url, err)
		}
	}
	for _, lemma := range []string{"lopen", "testwoord1"} {
		if _, err := repo.FindWordAudio(t.Context(), lemma); !errors.Is(err, domaindictionary.ErrNotFound) {
			t.Error("expected missing audio", err)
		}
	}
	root := t.TempDir()
	if err := os.Mkdir(root+"/words", 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root+"/words/eten.mp3", []byte("file"), 0600); err != nil {
		t.Fatal(err)
	}
	s := applicationdictionary.New(repo, infratts.NewLocalAudioStore(root), infratts.NoopProvider{})
	if got, err := s.LookupAudio(t.Context(), "lopen"); err != nil || got != (applicationdictionary.AudioResult{Lemma: "lopen"}) {
		t.Fatal(got, err)
	}
	if got, err := s.LookupAudio(t.Context(), "eten"); err != nil || !got.Cached || !got.Available || got.AudioURL != "/audio/words/eten.mp3" {
		t.Fatal(got, err)
	}
}

func TestWordWithoutDictionaryEntry(t *testing.T) {
	entry, err := testRepository(t).LookupToken(t.Context(), "leven", "leven")
	if err != nil || !entry.InWords || len(entry.Entries) != 0 || len(entry.Senses) != 2 {
		t.Fatal(entry, err)
	}
}

func TestSearchRankingAndLiterals(t *testing.T) {
	if os.Getenv("DATABASE_URL") == "" {
		t.Skip("DATABASE_URL is unset")
	}
	ctx := t.Context()
	pool, err := infradatabase.Open(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = tx.Exec(ctx, `INSERT INTO words(lemma,senses,examples) VALUES ('zzprefix','[{"en":"curated"}]','[]');
 INSERT INTO dict_entries(lemma,en_meaning) VALUES ('zz','exact'),('zzprefix','other'),('zzother','other'),('zzx','plural of zz'),('zzlong','normal'),('zz%','percent'),('zz_','underscore'),('zz\','slash');
 INSERT INTO dict_forms(form,lemma) VALUES ('ZZ','zzprefix'),('zz','zzother'),('zz','zz')`)
	if err != nil {
		t.Fatal(err)
	}
	s := applicationdictionary.New(New(tx), nil, nil)
	_, items, err := s.Search(ctx, "zz", "30")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, item := range items {
		got = append(got, item.Lemma)
	}
	if len(got) != 8 || !slices.Equal(got[:3], []string{"zz", "zzprefix", "zzother"}) || got[7] != "zzx" || items[0].MatchedForm != nil || items[1].EN != "curated" || items[1].MatchedForm == nil || *items[1].MatchedForm != "zz" || items[2].MatchedForm == nil {
		t.Fatal(got, items)
	}
	for _, literal := range []string{"zz%", "zz_", `zz\`} {
		_, items, err = s.Search(ctx, literal, "15")
		if err != nil || len(items) != 1 || items[0].Lemma != literal {
			t.Fatal(literal, items, err)
		}
	}
}

func TestFavoriteIsolationAndLookup(t *testing.T) {
	if os.Getenv("DATABASE_URL") == "" {
		t.Skip("DATABASE_URL is unset")
	}
	ctx := t.Context()
	pool, err := infradatabase.Open(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	suffix := time.Now().UnixNano()
	var a, b, wordID int64
	if err := tx.QueryRow(ctx, `INSERT INTO users(email,password_hash) VALUES($1,'!') RETURNING id`,
		fmt.Sprintf("dict-fav-%d-a@example.invalid", suffix)).Scan(&a); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, `INSERT INTO users(email,password_hash) VALUES($1,'!') RETURNING id`,
		fmt.Sprintf("dict-fav-%d-b@example.invalid", suffix)).Scan(&b); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(ctx, `SELECT id FROM words WHERE lemma='eten'`).Scan(&wordID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO user_progress(user_id,word_id,is_favorite) VALUES($1,$2,true)`, a, wordID); err != nil {
		t.Fatal(err)
	}
	repo := New(tx)
	if favorite, err := repo.FindUserWordFavorite(ctx, a, wordID); err != nil || !favorite {
		t.Fatal(favorite, err)
	}
	if favorite, err := repo.FindUserWordFavorite(ctx, b, wordID); err != nil || favorite {
		t.Fatal(favorite, err)
	}
	service := applicationdictionary.New(repo, infratts.NewLocalAudioStore(t.TempDir()), nil)
	for _, tc := range []struct {
		uid  int64
		want bool
	}{{a, true}, {b, false}} {
		entry, err := service.LookupForUser(ctx, tc.uid, "eten")
		if err != nil || entry.IsFavorite == nil || *entry.IsFavorite != tc.want {
			t.Fatal(entry, err)
		}
	}
	if entry, err := service.LookupForUser(ctx, a, "liepen"); err != nil || entry.InWords || entry.IsFavorite != nil {
		t.Fatal(entry, err)
	}
	if entry, err := service.Lookup(ctx, "eten"); err != nil || entry.IsFavorite != nil {
		t.Fatal(entry, err)
	}
}
