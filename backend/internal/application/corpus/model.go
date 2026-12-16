package applicationcorpus

import "thoth/backend/internal/domain/corpus"

type SearchInput struct {
	Query, Register string
	Limit, Offset   int
}

type WordExamplesInput struct {
	WordID        int64
	Register      string
	Limit, Offset int
}

type Page struct {
	Items   []domaincorpus.Sentence
	HasMore bool
}

type SearchResult struct {
	Query string
	Page
}

type WordExamplesResult struct {
	WordID int64
	Lemma  string
	Page
}
