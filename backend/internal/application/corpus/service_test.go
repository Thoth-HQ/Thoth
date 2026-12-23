package applicationcorpus

import (
	"context"
	"errors"
	"slices"
	"testing"

	"thoth/backend/internal/domain/corpus"
)

type fakeRepo struct {
	word         domaincorpus.WordContext
	fts, trigram []domaincorpus.Sentence
	filter       domaincorpus.Filter
	ts, pattern  string
	err          error
}

func (r *fakeRepo) FindCorpusLemmaContext(context.Context, string) (domaincorpus.WordContext, error) {
	return domaincorpus.WordContext{}, domaincorpus.ErrNotFound
}

func (r *fakeRepo) FindWordCorpusContext(context.Context, int64) (domaincorpus.WordContext, error) {
	return r.word, r.err
}

func (r *fakeRepo) ListWordFormsForLemma(context.Context, string) ([]string, error) {
	return nil, nil
}

func (r *fakeRepo) SearchCorpusFTS(_ context.Context, ts string, f domaincorpus.Filter) ([]domaincorpus.Sentence, error) {
	r.ts, r.filter = ts, f
	return r.fts, r.err
}

func (r *fakeRepo) SearchCorpusTrigram(_ context.Context, pattern string, f domaincorpus.Filter) ([]domaincorpus.Sentence, error) {
	r.pattern, r.filter = pattern, f
	return r.trigram, r.err
}

func TestMergeBeforePaging(t *testing.T) {
	a := domaincorpus.Sentence{ID: 1, NL: "Wij wachten op de trein."}
	b := domaincorpus.Sentence{ID: 2, NL: "Ik wacht op jou."}
	c := domaincorpus.Sentence{ID: 3, NL: "Ze wachten op ons."}
	r := &fakeRepo{fts: []domaincorpus.Sentence{a, b}, trigram: []domaincorpus.Sentence{a, c}}
	s := New(r)
	for offset, expected := range []domaincorpus.Sentence{a, b, c} {
		result, err := s.Search(t.Context(), SearchInput{Query: " wachten   op ", Register: "spoken", Limit: 1, Offset: offset})
		if err != nil || result.Query != "wachten op" || len(result.Items) != 1 || result.Items[0].ID != expected.ID || result.HasMore != (offset < 2) {
			t.Fatal(offset, result, err)
		}
		if offset == 1 && !slices.Equal(result.Items[0].Highlights, []string{"wacht", "op"}) {
			t.Fatal(result.Items)
		}
	}
	if r.filter.Register != domaincorpus.Spoken || r.pattern != "%wachten op%" || r.ts == "" || r.filter.MustPattern == "" {
		t.Fatal(r)
	}
}

func TestDefaultsAndFallback(t *testing.T) {
	r := &fakeRepo{}
	result, err := New(r).Search(t.Context(), SearchInput{Query: "er"})
	if err != nil || result.Items == nil || result.HasMore || r.filter.Limit != 11 || r.ts != "er" || r.pattern != "%er%" {
		t.Fatal(result, err, r)
	}
	r = &fakeRepo{}
	_, err = New(r).Search(t.Context(), SearchInput{Query: `%_\`})
	if err != nil || r.ts != "" || r.pattern != `%\%\_\\%` {
		t.Fatal(err, r)
	}
}

func TestWordExamples(t *testing.T) {
	r := &fakeRepo{word: domaincorpus.WordContext{ID: 42, Lemma: "fiets", Plural: "fietsen", Examples: []string{"Mijn fiets."}},
		fts: []domaincorpus.Sentence{{ID: 1, NL: "Twee fietsen."}, {ID: 1, NL: "Twee fietsen."}}}
	got, err := New(r).WordExamples(t.Context(), WordExamplesInput{WordID: 42, Limit: 1})
	if err != nil || got.Lemma != "fiets" || got.WordID != 42 || len(got.Items) != 1 || got.HasMore || !slices.Equal(got.Items[0].Highlights, []string{"fietsen"}) {
		t.Fatal(got, err)
	}
	if !slices.Equal(r.filter.ExcludeNL, r.word.Examples) || r.ts != "fiets | fietsen" {
		t.Fatal(r)
	}
	r.err = domaincorpus.ErrNotFound
	if _, err := New(r).WordExamples(t.Context(), WordExamplesInput{WordID: 42}); !errors.Is(err, domaincorpus.ErrNotFound) {
		t.Fatal(err)
	}
}

func TestValidationAndFailures(t *testing.T) {
	s := New(nil)
	for _, in := range []SearchInput{{Query: "a", Limit: -1}, {Query: "a", Limit: 31}, {Query: "a", Offset: -1}, {Query: "a", Offset: 201}, {Query: "a", Register: "bad"}} {
		if _, err := s.Search(t.Context(), in); !errors.Is(err, domaincorpus.ErrInvalidInput) {
			t.Fatal(in, err)
		}
		if _, err := s.WordExamples(t.Context(), WordExamplesInput{WordID: 1, Limit: in.Limit, Offset: in.Offset, Register: in.Register}); !errors.Is(err, domaincorpus.ErrInvalidInput) {
			t.Fatal(in, err)
		}
	}
	if _, err := s.WordExamples(t.Context(), WordExamplesInput{}); !errors.Is(err, domaincorpus.ErrInvalidInput) {
		t.Fatal(err)
	}
	r := &fakeRepo{err: context.Canceled}
	if _, err := New(r).Search(t.Context(), SearchInput{Query: "fiets"}); !errors.Is(err, context.Canceled) || r.pattern != "" {
		t.Fatal(err, r)
	}
}

func TestLastAllowedPage(t *testing.T) {
	r := &fakeRepo{}
	for i := range 211 {
		r.fts = append(r.fts, domaincorpus.Sentence{ID: int64(i + 1), NL: "fiets"})
	}
	for _, offset := range []int{190, 191, 200} {
		page, err := New(r).Search(t.Context(), SearchInput{Query: "fiets", Limit: 10, Offset: offset})
		if err != nil || len(page.Items) != 10 || page.HasMore != (offset == 190) {
			t.Fatal(offset, page, err)
		}
	}
}
