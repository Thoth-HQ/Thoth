package interfaceshttpcorpus

import "thoth/backend/internal/domain/corpus"

type Sentence struct {
	ID         int64    `json:"id"`
	NL         string   `json:"nl"`
	EN         string   `json:"en"`
	Register   string   `json:"register"`
	WordCount  int      `json:"word_count"`
	Highlights []string `json:"highlights"`
}

type SearchResult struct {
	Query   string     `json:"query"`
	Items   []Sentence `json:"items"`
	HasMore bool       `json:"has_more"`
}

type WordExamplesResult struct {
	WordID  int64      `json:"word_id"`
	Lemma   string     `json:"lemma"`
	Items   []Sentence `json:"items"`
	HasMore bool       `json:"has_more"`
}

func sentences(items []domaincorpus.Sentence) []Sentence {
	result := make([]Sentence, len(items))
	for i, item := range items {
		result[i] = Sentence{
			ID: item.ID, NL: item.NL, EN: item.EN, Register: string(item.Register),
			WordCount: item.WordCount, Highlights: item.Highlights,
		}
	}
	return result
}
