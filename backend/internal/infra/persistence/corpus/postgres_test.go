package infracorpus

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"thoth/backend/internal/application/corpus"
	"thoth/backend/internal/domain/corpus"
	"thoth/backend/internal/infra/database"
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
	tx, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	_, err = tx.Exec(t.Context(), `INSERT INTO corpus_sentences(nl,en,source,register,word_count,quality_score) VALUES
		('Ik hoor de bel.', 'I hear the bell.', 'curated', 'spoken', 4, 100),
		('We wachten hier.', 'We are waiting here.', 'curated', 'neutral', 3, 100),
		('Typ a_b in het vak.', 'Type a_b in the box.', 'curated', 'formal', 5, 85),
		('Typ axb in het vak.', 'Type axb in the box.', 'curated', 'formal', 5, 85)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = tx.Exec(t.Context(), `UPDATE words SET examples='[{"nl":"Ik bel je vanavond op."}]' WHERE lemma='opbellen'`)
	if err != nil {
		t.Fatal(err)
	}
	return New(tx)
}

func TestCorpusSearch(t *testing.T) {
	repo := testRepository(t)
	s := applicationcorpus.New(repo)
	for _, tc := range []struct {
		query, register string
		highlights      []string
	}{
		{"opbellen", "", []string{"opbellen", "bel op", "opgebeld"}},
		{"opbellen", "spoken", []string{"bel op"}},
		{"opgebeld", "neutral", []string{"opgebeld"}},
		{"eten", "", []string{"eten", "gegeten", "eet"}},
		{"wagen", "", []string{"wagen", "waagt"}},
		{"fiets", "formal", []string{"fietsen"}},
		{"lopen", "", []string{"lopen", "liepen"}},
		{"huis", "", []string{"huis", "huizen"}},
		{"wachten op", "", []string{"wachten op", "wacht op"}},
		{"aan het", "", []string{"aan het", "aan het"}},
		{"aan het", "neutral", []string{"aan het"}},
		{"er", "", []string{"er"}},
		{"%", "", []string{""}},
		{"_", "", []string{""}},
		{"a_b", "", []string{"a b"}},
		{"10%", "", []string{"10"}},
		{"_%", "", []string{}},
	} {
		t.Run(tc.query+"/"+tc.register, func(t *testing.T) {
			got, err := s.Search(t.Context(), applicationcorpus.SearchInput{Query: tc.query, Register: tc.register})
			if err != nil || len(got.Items) != len(tc.highlights) || got.HasMore {
				t.Fatalf("got %+v, want %v: %v", got, tc.highlights, err)
			}
			for i, item := range got.Items {
				if item.ID <= 0 || item.EN == "" || item.WordCount == 0 || item.Highlights == nil || strings.Join(item.Highlights, " ") != tc.highlights[i] {
					t.Fatalf("item %d: %+v, want %v", i, item, tc.highlights[i])
				}
				if tc.register != "" && string(item.Register) != tc.register {
					t.Fatal(item)
				}
			}
		})
	}
	// The Dutch dictionary reduces wachten and wacht to the same lexeme.
	rows, err := repo.SearchCorpusFTS(t.Context(), "wachten", domaincorpus.Filter{Limit: 10})
	if err != nil || !slices.ContainsFunc(rows, func(item domaincorpus.Sentence) bool { return strings.HasPrefix(item.NL, "Ik wacht ") }) {
		t.Fatal(rows, err)
	}
}

func TestCorpusWordExamplesAndPagination(t *testing.T) {
	ctx := t.Context()
	repo := testRepository(t)
	s := applicationcorpus.New(repo)
	word, err := repo.FindCorpusLemmaContext(ctx, "opbellen")
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"opbellen", "opgebeld"} {
		page, err := s.WordExamples(ctx, applicationcorpus.WordExamplesInput{WordID: word.ID, Limit: 1, Offset: i})
		if err != nil || len(page.Items) != 1 || !slices.Equal(page.Items[0].Highlights, []string{want}) || page.HasMore != (i == 0) {
			t.Fatal(page, err)
		}
	}
	got, err := s.WordExamples(ctx, applicationcorpus.WordExamplesInput{WordID: word.ID, Register: "spoken"})
	if err != nil || got.Items == nil || len(got.Items) != 0 || got.HasMore {
		t.Fatal(got, err)
	}
	if _, err := s.WordExamples(ctx, applicationcorpus.WordExamplesInput{WordID: 1 << 62}); !errors.Is(err, domaincorpus.ErrNotFound) {
		t.Fatal(err)
	}
	forms, err := repo.ListWordFormsForLemma(ctx, "LOPEN")
	if err != nil || !slices.Equal(forms, []string{"liepen", "lopen"}) {
		t.Fatal(forms, err)
	}
	for i, want := range []string{"aan het koken", "aan het werk"} {
		page, err := s.Search(ctx, applicationcorpus.SearchInput{Query: "aan het", Limit: 1, Offset: i})
		if err != nil || len(page.Items) != 1 || !strings.Contains(page.Items[0].NL, want) || page.HasMore != (i == 0) {
			t.Fatal(page, err)
		}
	}
}
