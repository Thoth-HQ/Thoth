package interfaceshttpdictionary

import (
	"thoth/backend/internal/domain/dictionary"
)

type WordSense struct {
	Pos         string  `json:"pos"`
	NL          string  `json:"nl"`
	EN          string  `json:"en"`
	ZH          string  `json:"zh,omitempty"`
	Article     *string `json:"article,omitempty"`
	IsReflexive *bool   `json:"is_reflexive,omitempty"`
}

type DictPOSEntry struct {
	Pos     string   `json:"pos"`
	Article *string  `json:"article"`
	IPA     *string  `json:"ipa"`
	Senses  []string `json:"senses"`
}

type Conjugation struct {
	PresentSG      string `json:"present_sg,omitempty"`
	PastSG         string `json:"past_sg,omitempty"`
	PastPL         string `json:"past_pl,omitempty"`
	PastParticiple string `json:"past_part,omitempty"`
}
type Degrees struct {
	Comparative string `json:"comparative,omitempty"`
	Superlative string `json:"superlative,omitempty"`
}
type RelatedLemma struct {
	Lemma     string  `json:"lemma"`
	Pos       string  `json:"pos"`
	Article   *string `json:"article,omitempty"`
	Separable string  `json:"separable,omitempty"`
}

type Result struct {
	Auxiliary     string         `json:"auxiliary,omitempty"`
	Separable     string         `json:"separable,omitempty"`
	Conjugation   *Conjugation   `json:"conjugation,omitempty"`
	Degrees       *Degrees       `json:"degrees,omitempty"`
	Collocations  []string       `json:"collocations,omitempty"`
	RelatedLemmas []RelatedLemma `json:"related_lemmas,omitempty"`
	IsFavorite    *bool          `json:"is_favorite,omitempty"`
	Query         string         `json:"query"`
	Lemma         string         `json:"lemma"`
	InWords       bool           `json:"in_words"`
	WordID        *int64         `json:"word_id,omitempty"`
	Article       *string        `json:"article,omitempty"`
	Plural        *string        `json:"plural,omitempty"`
	IPA           *string        `json:"ipa,omitempty"`
	Pos           *string        `json:"pos,omitempty"`
	Poses         []string       `json:"poses,omitempty"`
	Senses        []WordSense    `json:"senses,omitempty"`
	Entries       []DictPOSEntry `json:"entries,omitempty"`
	AudioURL      string         `json:"audio_url,omitempty"`
	Alternatives  []string       `json:"alternatives,omitempty"`
}

type AudioResult struct {
	Lemma     string `json:"lemma"`
	AudioURL  string `json:"audio_url"`
	Available bool   `json:"available"`
	Cached    bool   `json:"cached"`
}

func lookupResult(entry *domaindictionary.Entry) Result {
	result := Result{
		Auxiliary: entry.Auxiliary, Separable: entry.Separable, Collocations: entry.Collocations,
		Conjugation: (*Conjugation)(entry.Conjugation), Degrees: (*Degrees)(entry.Degrees),
		IsFavorite: entry.IsFavorite,
		Query:      entry.Query, Lemma: entry.Lemma, InWords: entry.InWords, WordID: entry.WordID,
		Article: entry.Article, Plural: entry.Plural, IPA: entry.IPA, Pos: entry.Pos, Poses: entry.Poses,
		AudioURL: entry.AudioURL, Alternatives: entry.Alternatives,
		Senses: make([]WordSense, len(entry.Senses)), Entries: make([]DictPOSEntry, len(entry.Entries)),
	}
	for _, related := range entry.RelatedLemmas {
		result.RelatedLemmas = append(result.RelatedLemmas, RelatedLemma(related))
	}
	for i, sense := range entry.Senses {
		result.Senses[i] = WordSense(sense)
	}
	for i, pos := range entry.Entries {
		result.Entries[i] = DictPOSEntry(pos)
	}
	return result
}

type SearchResult struct {
	Query string        `json:"query"`
	Items []SearchMatch `json:"items"`
}
type SearchMatch struct {
	Lemma       string  `json:"lemma"`
	InWords     bool    `json:"in_words"`
	WordID      *int64  `json:"word_id,omitempty"`
	Article     *string `json:"article,omitempty"`
	Pos         *string `json:"pos,omitempty"`
	EN          string  `json:"en"`
	ZH          string  `json:"zh,omitempty"`
	MatchedForm *string `json:"matched_form,omitempty"`
}
