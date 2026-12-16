package domaincorpus

import "context"

type Filter struct {
	Register      Register
	ExcludeNL     []string
	BoostPattern  string
	MustPattern   string
	Limit, Offset int
}

type Repository interface {
	FindWordCorpusContext(ctx context.Context, id int64) (WordContext, error)
	FindCorpusLemmaContext(ctx context.Context, lemma string) (WordContext, error)
	ListWordFormsForLemma(ctx context.Context, lemma string) ([]string, error)
	SearchCorpusFTS(ctx context.Context, query string, filter Filter) ([]Sentence, error)
	SearchCorpusTrigram(ctx context.Context, pattern string, filter Filter) ([]Sentence, error)
}
