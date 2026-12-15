package infradictionary

import (
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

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
		if _, err := repo.FindWordAudio(t.Context(), lemma); err != domaindictionary.ErrNotFound {
			t.Error("expected missing audio", err)
		}
	}
	s := applicationdictionary.New(repo, infratts.NewLocalAudioStore(t.TempDir()), infratts.NoopProvider{})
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
